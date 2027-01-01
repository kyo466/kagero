// Botに、Kageroの画面と自分の設定を把握させる。頼まれた設定の変更は、確認欄に出し、本人のOKの後にKageroが行う
import { MEMBERS } from './agents.js';
import * as comfy from './comfy.js';
import * as db from './db.js';
import { GUIDE } from './guide.js';

const fail = (m) => { throw new Error(m); };
// ---- 今の設定 ----
const DAYS = [...'日月火水木金土'];
const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const RUN = { ok: '成功', bad: '異常', fail: '失敗', timeout: '時間切れ', stopped: '停止', lost: '中断', running: '実行中' };
const one = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const dayText = (d) => ({ 1111111: '毎日', '0111110': '平日', 1000001: '土日' }[d] || DAYS.filter((_, i) => d[i] === '1').join('・'));
function timing(s) {
  if (s.type === 'every') return s.minutes < 60 ? `${s.minutes}分ごと` : `${s.minutes / 60}時間ごと`;
  if (s.type === 'month') return `毎月${s.day}日 ${s.time}`;
  if (s.type === 'once') return `1回だけ ${when(s.at)}`;
  return `${dayText(s.days)} ${s.time}`;
}
const jobName = (j) => one(j.title || j.prompt.split('\n')[0], 40);
const jobState = (j, s = JSON.parse(j.sched)) => (j.enabled ? `動いている。次は ${when(j.next_at)}` : s.type === 'once' ? '終了' : '一時停止中');
const name = (id) => MEMBERS[id]?.name || id;
const base = (id) => MEMBERS[id]?.base || id;
const IMAGE = { comfy: 'ComfyUI', simple: 'シンプルな図' };
const chosenOf = (bot) => JSON.parse(bot.tools || '[]').map((id) => db.getTool(id)).filter(Boolean);
const readers = (ai) => Object.keys(MEMBERS).filter((id) => MEMBERS[id].chat && !MEMBERS[id].removed && base(id) !== base(ai));
const postText = (a) => (a ? `オン（投稿先: ${db.getTool(a.tool)?.name || '切断済み'}、レビュー担当: ${name(a.reviewer)}、アイキャッチ画像: ${IMAGE[a.image || 'simple']}）` : 'オフ');

// 端末の名前とURLは、AIに渡さない
function phones() {
  const all = db.listDevices(), on = all.filter((d) => d.allowed).length, wait = all.length - on;
  return `${on ? `接続済みの端末が${on}台ある。スマホでは、前に開いたURLかホーム画面のアイコンから開くだけ` : '接続済みの端末はない'}${wait ? `。「接続」を待っている端末が${wait}台ある` : ''}`;
}

function state(bot) {
  const mine = chosenOf(bot), others = db.listTools().filter((t) => !mine.some((m) => m.id === t.id)), names = (l) => l.map((t) => `「${t.name}」`).join('') || 'なし', auto = bot.auto && JSON.parse(bot.auto);
  const works = !auto || mine.some((t) => t.id === auto.tool), jobs = db.listJobs(bot.id), c = comfy.state?.();
  return `- 使うAI: ${name(bot.ai)}
- プロジェクト: ${(bot.project_id && db.getProject(bot.project_id)?.name) || 'なし'}
- Web検索: ${bot.search ? 'オン（自動投稿の記事では使わない）' : MEMBERS[bot.ai].web ? 'オフ' : '使えない（ClaudeとCodexのBotだけ）'}
- Kageroの記録を見る: ${bot.records ? 'オン' : 'オフ'}
- 外部ツール: 選択中 ${names(mine)}、接続済みで選択していないもの ${names(others)}${MEMBERS[bot.ai].tools ? '' : '（外部ツールと自動投稿を使えるのは、ClaudeのBotだけ）'}
- 自動投稿: ${postText(auto)}${works ? '' : '。ただし、投稿先が選択されていないため動かない'}
- ComfyUI: ${c?.on ? (c.error ? '使えない（' + c.error + '）' : '使える') : '未接続'}
- スマホ連携: ${phones()}
- スケジュール: ${jobs.length ? jobs.map((j) => `\n  - 番号${j.id}「${j.kind === 'run' ? one(j.title, 40) : jobName(j)}」${timing(JSON.parse(j.sched))}。${jobState(j)}${j.last_status ? `。前回 ${when(j.last_run)} ${RUN[j.last_status] || ''}` : ''}${j.kind === 'run' ? '。PCのコマンド' : ''}`).join('') : 'なし'}`;
}
// canChange = 設定を変える道具を渡しているとき
export const note = (bot, canChange) => `
- あなたは「Kagero」というWindowsアプリの中のBotです。アプリの画面と、あなたの今の設定は、次に書いてあります。尋ねられたら、これを見て具体的に答えます。前の会話と食い違うときは、こちらが今の正しい状態です。
- Kageroの使い方を尋ねられたら、入口だけでなく、最後まで終わる手順を、押すボタンの名前で順に案内します。あなたの今の設定で済んでいることは、済んでいると先に伝え、残りだけを案内します。
- 「画面はわかりません」「画面の写真を送ってください」のように、依頼主に調べさせる返事はしません。使い方の説明は下にすべてあります。下にない機能を尋ねられたら、「今のKageroにはありません」と言い切り、近いことができる方法があれば案内します。ボタンの名前や場所を作り話で補ってはいけません。
<Kageroの画面>
${GUIDE}
</Kageroの画面>
<あなたの今の設定>
${state(bot)}
</あなたの今の設定>${canChange ? `
- 依頼主に、あなたのスケジュールか自動投稿の設定を変えるよう頼まれたら、手順を説明するのではなく、道具「change_settings」を使います。確認欄が出て、依頼主がOKを押すと変わります。頼まれたことが複数あれば、1回にまとめます。頼まれていない変更は加えず、気になる点は返事で伝えます。道具を使わずに「変えました」「確認欄を出しました」と書かないでください。
- この道具で変えられるのは、AIに頼む予約の再開、一時停止、時刻、曜日、依頼文と、自動投稿のオン・オフ、画像の方法、レビュー担当だけです。ほかは、画面での操作を具体的に案内します。` : ''}`;

// ---- 設定を変える ----
let app = null; // 予約と自動投稿の処理。jobs.js が渡す（読み込みが輪にならないように）
export const use = (v) => { app = v; };
export const ready = () => !!app;
export const client = (bot) => ({
  bot, close() {},
  tools: async () => [{ name: 'change_settings', description: 'このBotのスケジュールと自動投稿の設定を変える。変えるものだけを書く。', inputSchema: { type: 'object', properties: {
    schedule: { type: 'object', description: '今ある予約を変える', properties: {
      number: { type: 'integer', description: '予約の番号' }, enabled: { type: 'boolean', description: 'true=再開、false=一時停止' }, time: { type: 'string', description: '時刻。例: 05:00' },
      days: { type: 'array', items: { type: 'string', enum: DAYS }, description: '動かす曜日のすべて' }, prompt: { type: 'string', description: '新しい依頼文の全文。一部だけ変えるときも全文を書く' } }, required: ['number'] },
    autopost: { type: 'object', properties: {
      on: { type: 'boolean' }, image: { type: 'string', enum: ['simple', 'comfy'], description: 'simple=シンプルな図、comfy=ComfyUI' }, reviewer: { type: 'string', enum: readers(bot.ai), description: 'レビュー担当' } }, required: ['on'] } } } },
  { name: 'read_schedule', description: 'このBotの予約の依頼文を、全文読む。依頼文の一部を変える前に使う。', inputSchema: { type: 'object', properties: { number: { type: 'integer' } }, required: ['number'] } }],
  call: async (_, a) => { const j = job(bot.id, a?.number); return { text: `${timing(JSON.parse(j.sched))}。${jobState(j)}\n<依頼文>\n${j.prompt}\n</依頼文>`, link: '' }; },
});
function job(botId, n) {
  const j = db.listJobs(botId).find((x) => x.id === Number(n)) || fail('その番号の予約はありません');
  if (j.kind === 'run') fail('PCのコマンドの予約は、ここでは変えられません。スケジュールの帯を押して、画面で変えてください');
  return j;
}
const snap = (j) => j && [j.sched, j.prompt, j.enabled, j.title, j.skill_id].join('\n');

// 確認欄に出す内容を作る。出したものが、そのまま行われる
export function check(args, botId) {
  const bot = db.getBot(botId), s = args?.schedule, a = args?.autopost, titles = [], lines = [], change = {}, before = {};
  let after = null; const oldAuto = bot.auto ? JSON.parse(bot.auto) : null; let newAuto = oldAuto;
  if (a) {
    if (typeof a.on !== 'boolean') fail('自動投稿をオンにするか、オフにするかを指定してください');
    if (a.on) {
      const wps = chosenOf(bot).filter((t) => t.kind === 'wordpress'), image = a.image || oldAuto?.image || 'simple';
      if (!wps.length) fail('投稿先がありません。先に、Botの「設定」の「外部ツール」でWordPressを選択してもらってください');
      if (wps.length > 1 && !oldAuto) fail('投稿先が複数あります。Botの「設定」の「自動投稿」で選んでもらってください');
      if (image === 'comfy' && image !== oldAuto?.image && !comfy.ready()) fail('ComfyUIに接続していません。先に「メンバー」の「外部ツール」で接続してもらってください');
      newAuto = JSON.parse(app.auto.clean({ tool: wps.find((t) => t.id === oldAuto?.tool)?.id ?? wps[0].id, reviewer: a.reviewer || oldAuto?.reviewer || readers(bot.ai)[0], image }, bot.ai, JSON.parse(bot.tools)));
    } else newAuto = null;
    if (JSON.stringify(newAuto) !== JSON.stringify(oldAuto)) {
      titles.push(!oldAuto ? '自動投稿をオン' : !newAuto ? '自動投稿をオフ' : '自動投稿の設定を変更');
      lines.push('## 自動投稿', `- 今: ${postText(oldAuto)}`, `- 変更後: ${postText(newAuto)}`); change.auto = newAuto; before.auto = bot.auto;
    }
  }
  if (s) {
    const j = job(botId, s.number), old = JSON.parse(j.sched), next = { ...old }, part = [];
    if (s.time !== undefined || s.days !== undefined) {
      if (s.time !== undefined) { if (!['week', 'month'].includes(old.type)) fail('この予約は、時刻で動くものではありません。画面の「編集」で変えてもらってください'); next.time = String(s.time).padStart(5, '0'); }
      if (s.days !== undefined) { if (old.type !== 'week' || !Array.isArray(s.days)) fail('この予約は、曜日で動くものではありません。画面の「編集」で変えてもらってください'); next.days = DAYS.map((d) => (s.days.includes(d) ? '1' : '0')).join(''); }
    }
    const sched = app.cleanSched(next), prompt = s.prompt === undefined ? j.prompt : String(s.prompt).trim(), on = s.enabled === undefined ? !!j.enabled : s.enabled === true, at = app.nextAt(sched);
    if (!prompt || prompt.length > 4000) fail('依頼文は1〜4000文字にしてください');
    if (on && !at) fail('日時が過ぎています。画面の「編集」で選び直してもらってください');
    if (!on && sched.type === 'once') fail('1回だけの予約は、一時停止できません。画面の「削除」で消してもらってください');
    if (on !== !!j.enabled) { titles.push(on ? '予約を再開' : '予約を一時停止'); part.push(`- 状態: ${jobState(j)} → ${on ? '動かす' : '一時停止'}`); }
    if (timing(sched) !== timing(old)) { titles.push('予約の時刻を変更'); part.push(`- 時刻: ${timing(old)} → ${timing(sched)}`); }
    if (prompt !== j.prompt) { titles.push('依頼文を変更'); part.push('- 依頼文: 下の内容に入れ替え'); }
    if (part.length) {
      lines.push(`## 予約「${jobName(j)}」`, ...part, on ? `- 次に動くのは ${when(at)}` : '- 再開するまで動きません');
      if (prompt !== j.prompt) lines.push('### 新しい依頼文', prompt);
      change.job = { id: j.id, sched, prompt, on }; before.job = snap(j); after = on;
    }
  }
  if (!titles.length) fail('今の設定と同じです。変えるところはありません');
  // 人の確認なしで公開される状態になるなら、はっきり書く
  const live = newAuto && (after ?? db.listJobs(botId).some((j) => j.kind === 'ask' && j.enabled));
  if (live) lines.push('## 知っておいてください', `この予約で書いた記事は、レビューを通ると、OKを待たずに「${db.getTool(newAuto.tool)?.name}」に公開されます。1日1本までです。`);
  return { title: titles.join('、'), body: lines.join('\n'), change, before };
}
// OKの後。確認欄を出してから設定が変わっていたら、行わない
export function apply(botId, { change, before }) {
  const bot = db.getBot(botId), j = change.job && db.listJobs(botId).find((x) => x.id === change.job.id);
  if ((change.job && snap(j) !== before.job) || (before.auto !== undefined && bot.auto !== before.auto)) fail('確認欄を出した後に、設定が変わっています。キャンセルして、もう一度頼んでください');
  const auto = before.auto === undefined ? null : app.auto.clean(change.auto, bot.ai, JSON.parse(bot.tools));
  if (j) {
    const { id, sched, prompt, on } = change.job;
    if (JSON.stringify(sched) !== j.sched || prompt !== j.prompt) app.save(botId, { id, kind: 'ask', sched, prompt, title: j.title, skill: j.skill_id });
    if (on !== !!db.listJobs(botId).find((x) => x.id === id).enabled) app.act(botId, { id, action: on ? 'resume' : 'pause' });
  }
  if (auto !== null) db.updateBot(botId, { auto });
  const now = j && db.listJobs(botId).find((x) => x.id === j.id);
  return now ? (now.enabled ? `次に動くのは ${when(now.next_at)} です` : '予約は一時停止中です') : `自動投稿は${auto ? 'オン' : 'オフ'}です`;
}
