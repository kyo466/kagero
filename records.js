// Kageroの記録（タスク・スケジュール・使用量・会話）を、選んだBotに見せる。見るだけで、変える道具は持たせない。
// DBをそのまま開かせず、ここで選んだ項目だけを文章にして渡す。パスワード、通知先、端末、コマンドの中身は渡さない
import * as db from './db.js';
import { MEMBERS } from './agents.js';
import { leaks } from './hidden.js';

const MAX = 30_000;
const STATUS = { queued: '順番待ち', working: '作業中', reviewing: 'レビュー中', waiting: '確認待ち', merging: '取り込み中', done: '完了', failed: '停止（要対応）', stopped: '停止中' };
const RUN = { ok: '成功', bad: '異常', fail: '失敗', timeout: '時間切れ', stopped: '停止', lost: '中断', running: '実行中' };
const fail = (m) => { throw new Error(m); };
const when = (t) => new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const name = (who) => MEMBERS[who]?.name || who;
const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const one = (s, n = 120) => cut(String(s ?? '').replace(/\s+/g, ' ').trim(), n);
// 会話に貼られた鍵などを、行ごとに伏せる
const safe = (s) => s.split('\n').map((l) => (leaks(l) ? '（パスワードや鍵らしい文字があるため、表示しません）' : l)).join('\n');

function timing(json) {
  const s = JSON.parse(json);
  if (s.type === 'every') return s.minutes < 60 ? `${s.minutes}分ごと` : `${s.minutes / 60}時間ごと`;
  if (s.type === 'month') return `毎月${s.day}日 ${s.time}`;
  if (s.type === 'once') return `1回だけ ${when(s.at)}`;
  return `${s.days === '1111111' ? '毎日' : [...'日月火水木金土'].filter((_, i) => s.days[i] === '1').join('・')} ${s.time}`;
}
function day(v, end) {
  if (v == null || v === '') return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/), t = m && new Date(+m[1], +m[2] - 1, +m[3] + (end ? 1 : 0)).getTime();
  return t || fail('日付は 2026-12-28 の形で指定してください');
}

// bot = 見る側のBot。プロジェクトのBotには、そのプロジェクトの分だけを見せる。upto = 自分の会話で、もう返事をしたところ
export function client(bot, upto = Infinity) {
  const scope = bot.project_id ?? null;
  const bots = () => db.listBots().filter((b) => scope == null || b.project_id === scope || b.id === bot.id);
  const tasks = () => db.listTasks().filter((t) => scope == null || t.project_id === scope);
  const jobs = () => { const ids = new Set(bots().map((b) => b.id)); return db.allJobs().filter((j) => ids.has(j.bot_id)); };
  const mine = (room, id) => room === 'b' + bot.id && id > upto;
  const taskLine = (t) => `t${t.id} ／ ${STATUS[t.status]} ／ ${one(t.title, 60)} ／ プロジェクト: ${t.project_name || 'なし'} ／ ${t.searcher ? name(t.searcher) + '→' : ''}${name(t.maker)}${t.checker ? '→' + name(t.checker) : ''} ／ 更新 ${when(t.updated_at)}`;
  const jobLine = (j) => `${one(j.title || j.prompt, 60)} ／ Bot: ${j.bot} ／ ${timing(j.sched)} ／ ${j.enabled ? `次回 ${when(j.next_at)}` : '一時停止中か終了'}${j.last_status ? ` ／ 前回 ${RUN[j.last_status] || j.last_status}（${when(j.last_run)}）` : ''}`;
  const run = {
    list_waiting() {
      const out = tasks().filter((t) => ['waiting', 'failed', 'stopped'].includes(t.status)).map((t) => `タスク ／ ${taskLine(t)}`);
      const rooms = [...bots().map((b) => ['b' + b.id, `Bot「${b.name}」`, b]), ...tasks().map((t) => ['t' + t.id, `タスク「${one(t.title, 40)}」`])];
      for (const [room, label, b] of rooms) {
        if (b) for (const p of db.listProposals(b.id)) if (['waiting', 'failed'].includes(p.status)) out.push(`確認欄 ／ ${room} ／ ${label} ／ ${p.tool}: ${one(p.args.title, 60)} ／ ${p.status === 'failed' ? '失敗した' : 'OK待ち'}`);
        if (b?.status === 'failed') out.push(`返信が停止 ／ ${room} ／ ${label}`);
        for (const r of db.roomRules(room)) if (r.status === 'waiting') out.push(`「覚える」の確認 ／ ${room} ／ ${label} ／ ${one(r.text)}`);
      }
      for (const j of jobs()) if (j.enabled && ['bad', 'fail', 'timeout', 'lost'].includes(j.last_status)) out.push(`スケジュールの失敗 ／ ${jobLine(j)}`);
      return out.join('\n') || '依頼主を待っているものはありません';
    },
    list_tasks({ status = 'all' } = {}) {
      const list = tasks().filter((t) => status === 'all' || (status === 'active' ? t.status !== 'done' : t.status === 'done'));
      return list.slice(0, 50).map((t) => `${taskLine(t)}\n  最後の発言: ${one(t.last_text)}`).join('\n') + (list.length > 50 ? `\n…ほかに${list.length - 50}件` : '') || 'ありません';
    },
    list_bots: () => bots().map((b) => `b${b.id} ／ ${b.name}${b.id === bot.id ? '（あなた）' : ''} ／ ${name(b.ai)} ／ 役割: ${one(b.role, 60)} ／ 最後の会話 ${b.last_text ? when(b.last_at) : 'なし'}`).join('\n'),
    list_schedules: () => jobs().map(jobLine).join('\n') || 'ありません',
    usage() {
      const u = db.usageSummary(), sum = (l) => l.map((r) => `${name(r.who)} ${(r.fresh + r.cached + r.output).toLocaleString('ja-JP')}`).join('、') || 'なし';
      const ids = { t: new Set(tasks().map((t) => t.id)), b: new Set(bots().map((b) => b.id)) }, rows = (l, k) => l.filter((r) => ids[k].has(r.id)).slice(0, 10).map((r) => `  ${k}${r.id} ${one(r.title, 40)}: ${r.total.toLocaleString('ja-JP')}`).join('\n') || '  なし';
      return `契約プランの使用率（各社から最後に届いた値）:\n${u.limits.map((l) => `  ${name(l.who)} ${l.minutes >= 1440 ? `${Math.round(l.minutes / 1440)}日` : `${Math.round(l.minutes / 60)}時間`}の枠: ${l.resets_at && l.resets_at < Date.now() ? 'リセット済み（新しい値はまだ届いていない）' : `${Math.round(l.percent)}%${l.resets_at ? `、リセット ${when(l.resets_at)}` : ''}`}（${when(l.checked_at)}に確認）`).join('\n') || '  なし'}
Kagero全体のトークン数（読み書きの合計。使い回せた分も含む）:\n  今日: ${sum(u.today)}\n  7日間: ${sum(u.week)}
使用量の多いタスク（これまでの合計）:\n${rows(u.tasks, 't')}\nBotごと（これまでの合計）:\n${rows(u.bots, 'b')}`;
    },
    search_talk({ words = '', from, to } = {}) {
      const w = String(words).split(/[\s　]+/).filter(Boolean).slice(0, 5), a = day(from), b = day(to, true);
      if (!w.length && a == null && b == null) fail('探す言葉か、期間を指定してください');
      const list = db.searchTalk({ words: w, from: a, to: b, scope, self: bot.id }).filter((m) => !mine(m.room, m.id));
      const part = (t) => { const i = w.length ? Math.max(0, t.toLowerCase().indexOf(w[0].toLowerCase()) - 80) : 0; return (i ? '…' : '') + one(t.slice(i), 240); };
      return list.slice(0, 40).map((m) => `${m.room} ／ 発言${m.id} ／ ${when(m.created_at)} ／ ${one(m.title, 40)} ／ ${speaker(m.room, m.who)}: ${part(safe(m.text))}`).join('\n') + (list.length > 40 ? '\n…これより古いものは省略しています。期間か言葉を絞ってください' : '') || '見つかりませんでした。言葉を減らすか、別の言い方で探してください';
    },
    read_talk({ room, around } = {}) {
      const m = String(room ?? '').match(/^([bt])(\d+)$/) || fail('部屋は b3 や t5 の形で指定してください'), id = Number(m[2]);
      const it = (m[1] === 'b' ? bots() : tasks()).find((x) => x.id === id) || fail('その会話は見つかりません');
      const all = (m[1] === 'b' ? db.getBotMessages(id) : db.getMessages(id)).filter((x) => !mine(m[0], x.id));
      const at = around == null ? all.length - 1 : all.findIndex((x) => x.id === Number(around));
      if (around != null && at < 0) fail('その発言は見つかりません');
      const list = around == null ? all.slice(-30) : all.slice(Math.max(0, at - 10), at + 20), out = [];
      let size = 0;
      // 入りきらないときは、指定した発言（なければ最後）に近いものを残す
      const focus = around == null ? all.at(-1)?.id : Number(around), near = list.map((x) => x.id).sort((p, q) => Math.abs(list.findIndex((x) => x.id === p) - list.findIndex((x) => x.id === focus)) - Math.abs(list.findIndex((x) => x.id === q) - list.findIndex((x) => x.id === focus)));
      const keep = new Set(); for (const n of near) { const len = Math.min(list.find((x) => x.id === n).text.length, 8000); if (keep.size && size + len > MAX) break; size += len; keep.add(n); }
      for (const x of list) if (keep.has(x.id)) out.push(`【発言${x.id} ／ ${when(x.created_at)} ／ ${speaker(m[0], x.who)}】\n${cut(safe(x.text), 8000)}${(x.files || []).map((f) => `\n（添付ファイル: ${f.name}）`).join('')}`);
      return `${m[1] === 't' ? taskLine(it) : `b${id} ／ Bot「${it.name}」`}\n全${all.length}件のうち${out.length}件\n\n${out.join('\n\n') || 'まだ会話はありません'}`;
    },
  };
  return {
    close() {},
    tools: async () => Object.entries(DEFS).map(([n, [description, properties = {}, required = []]]) => ({ name: n, description, inputSchema: { type: 'object', properties, required } })),
    call: async (n, a) => ({ text: Object.hasOwn(DEFS, n) ? cut(run[n](a || {}), MAX + 5000) : fail('その道具はありません'), link: '' }),
  };
}
const speaker = (room, who) => ({ user: '依頼主', system: '進行係', job: 'スケジュールの依頼', run: 'コマンドの結果', propose: '確認欄', bot: 'Bot' }[who] || name(who));
const DATE = { type: 'string', description: '日付。例: 2026-12-28' };
const DEFS = {
  list_waiting: ['依頼主の確認や対応を待っているもの（確認待ちや止まったタスク、確認欄、失敗したスケジュール）を見る。'],
  list_tasks: ['タスクの一覧と状態を、新しい順に見る。', { status: { type: 'string', enum: ['all', 'active', 'done'], description: 'active は完了していないもの' } }],
  list_schedules: ['スケジュールの一覧と、次回の予定、前回の結果を見る。'],
  usage: ['契約プランの使用率と、使用量を見る。'],
  list_bots: ['Botの一覧を見る。'],
  search_talk: ['Botとの会話とタスクの会話から、発言を新しい順に探す。言葉を空白で区切ると、すべてを含むものだけになる。期間だけでも探せる。', { words: { type: 'string', description: '短い言葉。例: 集客 チラシ' }, from: DATE, to: DATE }],
  read_talk: ['会話を読む。b3 はBot、t5 はタスク。aroundに発言の番号を入れると、その前後を読む。入れなければ、新しいところを読む。', { room: { type: 'string', description: 'b3 や t5' }, around: { type: 'integer' } }, ['room']],
};
export const READ = Object.keys(DEFS);
