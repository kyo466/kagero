// メンバーの管理。このPCで使えるAIを調べ、画面から増やせるようにする
import * as db from './db.js';
import { MEMBERS, grokCmd, localModels, OLLAMA_MAIN, register } from './agents.js';
import { run } from './proc.js';

for (const m of db.listMembers()) register(m);

// 増やせる土台。任意のコマンドは登録できない（触れる範囲を保証できないため）
const BASES = {
  claude: async () => ['opus', 'sonnet', 'haiku'],
  agy: async () => (await run('agy', ['models'], { timeoutMs: 20_000 })).out
    .split('\n').map((l) => l.split('\t')[0].trim()).filter((s) => /^[a-z0-9][\w.-]*$/i.test(s) && !/^fetching/i.test(s)),
  grok: async () => [...(await run(grokCmd(), ['models'], { timeoutMs: 20_000 })).out.matchAll(/^\s*[*-]\s+([a-z0-9][\w.-]*)/gim)].map((m) => m[1]),
  gemma: async () => (await localModels()).filter((m) => m.talks).map((m) => m.model),
};

export const list = () => Object.entries(MEMBERS).map(([id, m]) => ({
  id, name: m.name, base: m.base || id, model: m.model || '', custom: !!m.custom, removed: !!m.removed,
  local: (m.base || id) === 'gemma', note: m.note || '', chatNote: m.chatNote || '',
  make: !!m.make, check: !!m.check, chat: !!m.chat, tools: !!m.tools, web: !!m.web,
}));

const versions = new Map(); // 起動中は変わらないので1回だけ調べる
async function version(cmd) {
  if (!versions.has(cmd)) {
    const r = await run(cmd, ['--version'], { timeoutMs: 15_000 }).catch(() => null);
    versions.set(cmd, r?.code === 0 ? r.out.match(/\d+(?:\.\d+)+/)?.[0] || '' : null);
  }
  return versions.get(cmd);
}
export async function status() {
  const [claude, codex, agy, grok, local] = await Promise.all([version('claude'), version('codex'), version('agy'), version(grokCmd()), localModels().catch(() => null)]);
  return { versions: { claude, codex, agy, grok }, localMain: OLLAMA_MAIN, local };
}
export async function models(base) {
  if (!Object.hasOwn(BASES, base)) throw new Error('この種類は追加できません');
  const found = await BASES[base]().catch(() => []);
  if (!found.length) throw new Error('選べるモデルが見つかりませんでした');
  return found;
}
export async function add({ name, base, model, check }) {
  name = String(name ?? '').trim();
  if (!name || name.length > 30) throw new Error('名前は1〜30文字で入力してください');
  if (list().some((m) => !m.removed && m.name === name)) throw new Error('同じ名前のメンバーがいます');
  if (!(await models(base)).includes(model)) throw new Error('モデルを選んでください');
  if (base === 'gemma') { // 設定の都合で返事をしないモデルがあるので、入れる前に一度話しかける
    await MEMBERS.gemma.chat('短く答えてください。', [{ who: 'user', text: 'こんにちは' }], { model, name, child() {}, usage() {}, limits() {} })
      .catch((e) => { throw new Error(`動作を確認しましたが、会話できませんでした（${e.message.split('\n')[0]}）`); });
  }
  const row = { name, base, model, can_check: check && MEMBERS[base].check ? 1 : 0 };
  register({ ...row, id: db.addMember(row), removed: 0 });
}
export function remove(id) {
  if (!Object.hasOwn(MEMBERS, id) || !MEMBERS[id].custom) throw new Error('標準のメンバーはアンインストールできません');
  const bots = db.listBots().filter((b) => b.ai === id).map((b) => b.name);
  if (bots.length) throw new Error(`Bot「${bots.join('、')}」が使っています。先にBotの設定で、使うAIを変更してください`);
  if (db.tasksWithStatus('queued', 'working', 'reviewing', 'waiting', 'failed', 'stopped', 'merging').some((t) => [t.maker, t.checker, t.searcher].includes(id))) {
    throw new Error('このメンバーが担当しているタスクが終わっていません');
  }
  db.removeMember(id);
  MEMBERS[id].removed = true;
}
