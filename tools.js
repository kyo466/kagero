// 外部ツール(MCP)。AIとMCPサーバーの間にKageroが入り、見る操作だけを通す。変える操作は、本人のOKまで預かる
import * as self from './self.js';
import http from 'node:http';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as db from './db.js';
import * as comfy from './comfy.js';
import { leaks } from './hidden.js';
import { lineDiff } from './linediff.js';
import { connect } from './mcp.js';
import { READ, client } from './records.js';
import { lock, unlock } from './secret.js';

const fail = (m) => { throw new Error(m); };
// 種類ごとに、AIに見せる道具を決めておく（サーバー側の自己申告は信じない）。書いていない道具は渡さない
// check は、確認欄に出す内容をそろえる。確認欄に出したものが、そのまま実行される
const own = (file, env) => connect(process.execPath, [path.join(db.ROOT, file)], { ...env, ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }) });
export function article(a) {
  const title = typeof a?.title === 'string' ? a.title.trim() : '', body = typeof a?.body === 'string' ? a.body.trim() : '';
  if (!title || title.length > 200) fail('題名は1〜200文字にしてください');
  if (!body || body.length > 60_000) fail('本文は1〜60,000文字にしてください');
  return { title, body };
}
// 人が仕上げる前提の、読者に見せない部分。見出しや1行だけの「公開前の確認」などを見つける（文の中に出てくるものは数えない）
export function unfinished({ title, body }) {
  if (/要確認/.test(title + body)) return '「要確認」と書かれた箇所';
  if (/[（(【\[]ここに[^\n）)】\]]{0,40}[）)】\]]/.test(body)) return '「（ここに…）」と書かれた箇所';
  return body.match(/^[ \t]*(?:#{1,4}|\*\*|【|■)?[ \t]*((?:タイトル|題名)の?(?:案|候補)|公開前の?(?:確認|チェック)(?:事項|リスト)?)[ \t]*(?:[（(][^\n）)]*[）)])?[ \t]*[:：]?[ \t]*(?:\*\*|】)?[ \t]*$/m)?.[1].replace(/^.*$/, '「$&」の部分') || '';
}
const KINDS = {
  wordpress: {
    read: ['list_posts', 'read_post'], ask: ['save_draft'], label: '記事の確認', place: 'WordPressの記事一覧',
    wait: '依頼主の画面に確認欄を出します。まだ保存も公開もされていません。確認欄にある「公開する」「日時を予約」「下書きに保存」のどれかのボタンを依頼主が押すと実行されることを、短く伝えてください。',
    can: '記事を読むことと、新しい記事の保存を頼むことができます。公開するか、日時を予約するか、下書きにするかは、依頼主が確認欄のボタンで選びます。あなたが公開や予約をすることはできません。今ある記事の上書き・削除はできません',
    open: (t, pass) => own('wpserver.js', { WP_URL: t.url, WP_USER: t.login, WP_PASS: pass }),
    check: article,
    form({ url, login }) {
      const t = { url: siteUrl(url ?? ''), login: String(login ?? '').trim() };
      if (!t.login) fail('ユーザー名とアプリケーションパスワードを入力してください');
      return t;
    },
  },
  notion: {
    read: ['search_pages', 'read_page', 'read_database'], ask: ['create_page'], label: 'ページ作成の確認', place: 'Notion',
    wait: '依頼主の画面に確認欄を出します。まだ作成されていません。OKを押すとページが作成されることを、短く伝えてください。',
    can: '許可されたページとデータベースを読むことと、新しいページの作成を頼むことができます。今あるページの上書き・削除はできません。作る場所が分からないときは、先に探すか、依頼主に聞きます',
    open: (t, pass) => own('notionserver.js', { NOTION_TOKEN: pass }),
    async check(a, c) { // 作る場所の名前は、AIの説明ではなくNotionに聞いたものを見せる
      const v = article(a), p = JSON.parse((await c.call('resolve_parent', { id: a.parent_id })).text);
      return { ...v, parent_id: p.id, parent: p.name };
    },
    form: () => ({ url: 'https://www.notion.so/', login: '' }),
  },
  github: {
    read: ['list_repos', 'list_issues', 'read_issue', 'list_commits', 'read_file'], ask: ['create_issue', 'save_file'], label: 'Issue作成の確認', place: 'GitHub',
    wait: '依頼主の画面に確認欄を出します。まだ作成されていません。OKを押すとIssueが作成されることを、短く伝えてください。',
    can: '許可されたリポジトリのファイル・コミット・Issue・PRを読むこと、新しいIssueの作成を頼むこと、非公開のリポジトリに文章や表のファイル（.md .txt .csv .tsv）の保存と更新を頼むことができます。公開のリポジトリへの保存、コードの変更、コメント、マージ、削除はできません。保存を頼まれて場所の指定がなければ、内容に合うファイル名を付けます。リポジトリが分からないときは、先に一覧を見るか、依頼主に聞きます',
    open: (t, pass) => own('githubserver.js', { GITHUB_PAT: pass }),
    async check(a, c) {
      const v = article(a), p = JSON.parse((await c.call('resolve_parent', { id: a.repo })).text);
      return { ...v, repo: p.id, parent: p.name };
    },
    // 道具ごとに違うところ
    acts: { save_file: {
      label: 'ファイル保存の確認',
      wait: '依頼主の画面に確認欄を出します。まだ保存されていません。OKを押すと保存されることを、短く伝えてください。',
      async check(a, c) {
        const body = typeof a?.content === 'string' ? a.content.replace(/\r\n/g, '\n').replace(/^\ufeff/, '').replace(/\n*$/, '\n') : '';
        if (!body.trim() || body.length > 60_000) fail('内容は1〜60,000文字にしてください');
        if (leaks(body)) fail('パスワードや鍵らしい文字が含まれているため、保存できません。その部分を除いてください');
        const f = JSON.parse((await c.call('resolve_file', { id: a.repo, path: a.path })).text), v = { title: f.path, body, repo: f.id, parent: f.name };
        if (!f.sha) return v;
        if (f.old === body) fail('今あるファイルと同じ内容です。保存の必要はありません');
        return { ...v, sha: f.sha, crlf: f.crlf, bom: f.bom, diff: lineDiff(f.old, body) };
      },
    } },
    form: () => ({ url: 'https://github.com/', login: '' }),
  },
};
// Kageroの記録も、同じ窓口から見せる（接続の一覧には出ない。Botの設定で選ぶ）
const RECORDS = { read: READ, ask: [] };
// Bot自身の設定の変更。これも接続の一覧には出ない
const SELF = { read: ['read_schedule'], ask: ['change_settings'], label: '設定変更の確認', place: 'スケジュールと、Botの「設定」',
  wait: '依頼主の画面に確認欄を出します。まだ変わっていません。OKを押すと変わることを、短く伝えてください。',
  check: (a, c) => self.check(a, c.bot.id) };
export const settings = (bot) => ({ id: 0, kind: 'self', name: 'Kageroの設定', bot });
export const records = (bot, upto) => ({ id: 0, kind: 'records', name: 'Kageroの記録', bot, upto });
// ComfyUI。このPCの中のソフトなので、パスワードも確認欄も要らない。接続は1つだけ（場所とモデルは comfy.js が覚える）
// 頼まれた内容を list に預かるだけで、描くのは返事が終わった後（bots.js）
const MAX_IMAGES = 2;
KINDS.comfy = {
  read: ['make_image'], ask: [], open: (t) => painter(t.list),
  can: '画像を作ることができます。依頼主が画像を求めたときだけ使います。確認欄は出ず、返事の後に描いて、この会話に届きます。道具を使わずに「描きます」と書かないでください',
};
export const canDraw = (t) => t.kind !== 'comfy' || comfy.ready();
// 画面に渡す一覧。場所（フォルダ）は渡さない
export const list = () => db.listTools().map((t) => {
  if (t.kind !== 'comfy') return t;
  const { model, models, error } = comfy.state(); return { ...t, model, models, error };
});
const painter = (list) => ({
  close() {},
  tools: async () => [{ name: 'make_image', description: '画像を1枚作る。依頼主が画像を求めたときだけ使う。描き始めるのは返事の後で、できた画像はこの会話に届く。文字、実在の人物、ほかの作品のキャラクター、性的な絵は描けない。',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string', description: '絵の内容。英語の短い言葉をカンマで区切り、主題、場所、光、色、構図の順に書く。人がいない絵は no humans で始める。例: no humans, cozy bakery storefront, wooden sign, morning light, warm colors, wide shot' }, shape: { type: 'string', enum: ['landscape', 'square', 'portrait'], description: '横長、正方形、縦長' }, name: { type: 'string', description: '画像の短い名前（日本語）' } }, required: ['prompt', 'shape', 'name'] } }],
  async call(_, a) {
    if (list.length >= MAX_IMAGES) fail(`1回の返事で作れる画像は${MAX_IMAGES}枚までです`);
    list.push({ prompt: comfy.clean(a?.prompt), shape: Object.hasOwn(comfy.SIZES, a?.shape) ? a.shape : 'landscape', name: String(a?.name ?? '').replace(/[\u0000-\u001f<>"\\/]/g, '').trim().slice(0, 40) || '画像' });
    return { text: '受け取りました。返事の後に描き始め、できた画像はこの会話に届きます。まだできていないので、「作りました」とは書かず、これから描くことを短く伝えてください。', link: '' };
  },
});
const kindOf = (kind) => (kind === 'records' ? RECORDS : kind === 'self' ? SELF : KINDS[kind]);
const actOf = (kind, action) => ({ ...kindOf(kind), ...kindOf(kind)?.acts?.[action] });
export const can = (kind) => KINDS[kind].can;
const passwords = new Map();
async function open(t) {
  if (t.kind === 'records') return client(t.bot, t.upto);
  if (t.kind === 'self') return self.client(t.bot);
  if (t.kind === 'comfy') return KINDS.comfy.open(t);
  if (!passwords.has(t.id)) passwords.set(t.id, await unlock(t.secret));
  return KINDS[t.kind].open(t, passwords.get(t.id));
}

export function siteUrl(v) {
  let u; try { u = new URL(/^[a-z]+:\/\//i.test(String(v).trim()) ? String(v).trim() : 'https://' + String(v).trim()); } catch { fail('URLを確認してください'); }
  if (u.username || u.password) fail('URLに、ユーザー名やパスワードを含めないでください');
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) fail('https:// で始まるURLを入力してください（パスワードを保護するためです）');
  return u.origin + u.pathname.replace(/\/(wp-admin|wp-login\.php|wp-json)(\/.*)?$/, '').replace(/\/*$/, '/');
}
const comfyTool = () => db.listTools().find((t) => t.kind === 'comfy')?.id ?? db.addTool({ kind: 'comfy', name: 'ComfyUI', url: '', login: '', secret: '' });
export async function add({ kind, name, password, ...rest }) {
  if (!Object.hasOwn(KINDS, kind)) fail('追加するサービスを選んでください');
  if (kind === 'comfy') { comfy.connect(rest.dir); return { id: comfyTool(), note: '' }; } // 接続済みなら、場所だけを変える
  const t = { kind, name: String(name ?? '').trim(), ...KINDS[kind].form(rest) }, pass = String(password ?? '').trim();
  if (!t.name || t.name.length > 30) fail('名前は1〜30文字で入力してください');
  if (!pass) fail('パスワードまたはトークンを入力してください');
  const c = await KINDS[kind].open(t, pass);
  let r;
  try { r = JSON.parse((await c.call('check_login', {})).text); } finally { c.close(); }
  return { id: db.addTool({ ...t, login: t.login || String(r.who).slice(0, 80), secret: await lock(pass) }), note: r.note || '' };
}
export function remove(id) { if (db.getTool(id)?.kind === 'comfy') comfy.disconnect(); passwords.delete(id); db.removeTool(id); }

// AIが1回返事をする間だけ開く窓口。このPCの中からだけ、毎回変わる合言葉で話せる
// auto = 自動投稿がオンのWordPressの番号（スケジュールの返事のときだけ）
export async function gate(list, auto = 0) {
  const token = randomBytes(24).toString('hex'), proposals = [], exposed = new Map(), clients = [];
  let server;
  const close = () => { server?.close(); server?.closeAllConnections(); for (const c of clients) c.close(); };
  try {
    await Promise.all(list.map(async (t) => {
      const c = await open(t), k = kindOf(t.kind); clients.push(c);
      for (const d of await c.tools()) {
        const ask = k.ask.includes(d.name);
        if (!ask && !k.read.includes(d.name)) continue;
        exposed.set(`t${t.id}_${d.name}`, { t, c, k: actOf(t.kind, d.name), ask, real: d.name, def: { name: `t${t.id}_${d.name}`, inputSchema: d.inputSchema,
          description: `【${t.name}】${d.description}${ask ? 'すぐには実行されず、依頼主の画面に確認欄が出る。依頼主がOKを押したときだけ実行される。' : ''}` } });
      }
    }));
    async function call({ name, arguments: args }) {
      const x = exposed.get(name) || fail('その道具はありません');
      if (!x.ask) return (await x.c.call(x.real, args || {})).text;
      if (x.t.kind === 'self' && proposals.some((p) => !p.tool_id)) fail('設定変更の確認欄は、1回の返事で1つだけです。すでに1つ出しています');
      const clean = await x.k.check(args, x.c);
      const left = x.t.id === auto && x.real === 'save_draft' && unfinished(clean);
      if (left) fail(`まだ受け取っていません。${left}が残っています。この記事は人が手直しせずに公開されるので、依頼に書かれていても、題名は1つに決め、読者に見せる文章だけにして、もう一度渡してください。確かめられないことは、印を付けずに消してください。`);
      if (proposals.length >= 3) fail('1回の返事で出せる確認は3つまでです');
      proposals.push({ tool_id: x.t.id, action: x.real, args: clean });
      return x.t.id === auto && x.real === 'save_draft' ? '受け取りました。この後、Kageroが別のAIによるレビュー、画像の作成、公開を行います。まだ公開されていません。条件に合わなければ、依頼主の確認欄に出ます。' : x.k.wait;
    }
    async function answer(m) {
      if (m.method === 'initialize') return { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kagero', version: '1' } };
      if (m.method === 'ping') return {};
      if (m.method === 'tools/list') return { tools: [...exposed.values()].map((x) => x.def) };
      if (m.method === 'tools/call') {
        try { return { content: [{ type: 'text', text: await call(m.params || {}) }] }; }
        catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
      }
      throw Object.assign(new Error('Method not found'), { code: -32601 });
    }
    const want = Buffer.from('Bearer ' + token);
    server = http.createServer(async (req, res) => {
      const got = Buffer.from(req.headers.authorization || '');
      if (got.length !== want.length || !timingSafeEqual(got, want) || req.headers.origin) { res.writeHead(403); return res.end(); }
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      try {
        let s = ''; req.setEncoding('utf8');
        for await (const d of req) { s += d; if (s.length > 400_000) { res.writeHead(413); return res.end(); } }
        const m = JSON.parse(s);
        if (m.id === undefined) { res.writeHead(202); return res.end(); }
        const r = await answer(m).then((result) => ({ result }), (e) => ({ error: { code: e.code || -32603, message: e.message } }));
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...r }));
      } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
    });
    await new Promise((ok, ng) => { server.once('error', ng); server.listen(0, '127.0.0.1', ok); });
    return { url: `http://127.0.0.1:${server.address().port}/`, token, names: [...exposed.keys()], proposals, close };
  } catch (e) { close(); throw e; }
}

// 本人が確認欄で選んだとき。預かった内容を、そのまま1回だけ実行する
// how: 'draft' = 下書き / 'publish' = 公開 / 'future' = at の日時に公開（WordPressだけ）
const MIN = 60_000;
function choose(t, p, { how = 'draft', at } = {}) {
  if (how === 'draft') return { tool: p.action, more: {} };
  if (t.kind !== 'wordpress' || p.action !== 'save_draft') fail('この操作はできません');
  if (how === 'publish') return { tool: 'publish_post', more: { how } };
  if (how !== 'future') fail('この操作はできません');
  // 1分以内の予約は、WordPressがその場で公開してしまう
  if (!Number.isSafeInteger(at) || at < Date.now() + 5 * MIN || at > Date.now() + 366 * 24 * 60 * MIN) fail('公開する日時は、5分以上先から1年以内で選んでください');
  return { tool: 'publish_post', more: { how, at } };
}
export async function decide(botId, id, action, choice) {
  const p = db.getProposal(id);
  if (!p || p.bot_id !== botId) fail('見つかりません');
  if (action === 'cancel') return void (db.moveProposal(id, ['waiting', 'failed'], 'cancelled') || fail('この確認は、すでに完了しています'));
  if (action === 'back') return back(p);
  if (action !== 'ok') fail('見つかりません');
  await execute(p, ['waiting', 'failed'], choice);
}
// 自動投稿だけが使う。day = 1日1本を数えるための日付
export const publishNow = (botId, id, day) => execute(db.getProposal(id), ['auto'], { how: 'publish' }, { auto: day });
async function execute(p, from, choice, mark = {}) {
  const id = p.id;
  if (!p.tool_id) {
    if (p.action !== 'change_settings' || (choice?.how ?? 'draft') !== 'draft') fail('この操作はできません');
    if (!db.moveProposal(id, from, 'running')) fail('この確認は、すでに完了しています');
    try { db.moveProposal(id, ['running'], 'done', self.apply(p.bot_id, JSON.parse(p.args))); } catch (e) { db.moveProposal(id, ['running'], 'failed', e.message); }
    return;
  }
  const t = db.getTool(p.tool_id) || fail('この外部ツールは切断されています');
  if (!KINDS[t.kind].ask.includes(p.action)) fail('この操作はできません');
  const { how, at, why, ...args } = JSON.parse(p.args), { tool, more } = choose(t, p, choice);
  const all = { ...args, ...more, ...mark };
  if (!db.moveProposal(id, from, 'running', '', '', all)) fail('この確認は、すでに完了しています');
  let c;
  try {
    c = await open(t);
    const image = t.kind === 'wordpress' && db.imageOf(p.bot_id, p.message_id);
    if (image && !all.media) { // 送り直しで、同じ画像を増やさない
      try { all.media = Number((await c.call('upload_image', { data: Buffer.from(image.data).toString('base64'), name: `kagero-${id}.jpg`, alt: args.title })).text); }
      catch (e) { fail(`画像を送れませんでした。${e.message}\n画像なしで進めるには、画像を押して削除してから、もう一度選んでください。`); }
      db.moveProposal(id, ['running'], 'running', '', '', all);
    }
    const r = await c.call(tool, { ...args, ...(more.at && { at: more.at }), media: image ? all.media : undefined });
    db.moveProposal(id, ['running'], 'done', r.text, r.link);
  } catch (e) { db.moveProposal(id, ['running'], 'failed', e.message); }
  finally { c?.close(); }
}
// 公開した記事を、下書きに戻す（Kageroから公開したものだけ）。何度押しても結果は同じ
async function back(p) {
  const t = db.getTool(p.tool_id) || fail('この外部ツールは切断されています'), args = JSON.parse(p.args), post = Number(p.result.match(/ID (\d+)/)?.[1]);
  if (t.kind !== 'wordpress' || p.status !== 'done' || args.how !== 'publish' || !post) fail('この記事は、下書きに戻せません');
  const c = await open(t);
  try { const r = await c.call('unpublish_post', { id: post }); db.moveProposal(p.id, ['done'], 'done', r.text, r.link, { ...args, how: 'back' }); } finally { c.close(); }
}
// 同じ題名の記事があるか（公開中、予約、下書き）
export async function sameTitle(toolId, title) {
  const c = await open(db.getTool(toolId) || fail('この外部ツールは切断されています'));
  try { return (await c.call('same_title', { title })).text === '1'; } finally { c.close(); }
}
const STATE = { auto: '自動投稿の準備中（まだ公開していない）', waiting: '依頼主の確認待ち（まだ実行していない）', running: '実行中', done: '実行済み', cancelled: '依頼主がキャンセルした（実行していない）', failed: '失敗した' };
export const label = (p) => `${actOf(p.tool_id ? db.getTool(p.tool_id)?.kind : 'self', p.action).label || '確認'}：${p.args.title}`;
// AIに見せる、確認欄の記録
export const record = (p) => `【確認欄の記録（Kageroが付けたもの。依頼主の発言ではない）】\n種類: ${actOf(p.kind, p.action).label}${p.args.sha ? '（更新）' : ''}（${p.tool}）\n状態: ${STATE[p.status]}${p.status === 'done' && p.kind === 'wordpress' ? `（${{ publish: p.args.auto ? '自動投稿で公開した' : '公開した', back: '公開した後、下書きに戻した', future: `${new Date(p.args.at).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })} に公開を予約した` }[p.args.how] || '下書きに保存した'}）` : ''}${p.args.parent ? `\n${p.action === 'save_file' ? '保存先' : '作る場所'}: ${p.args.parent}${p.args.parent_id ? `（ID ${p.args.parent_id}）` : ''}` : ''}\n題名: ${p.args.title}\n本文:\n${p.args.body}`;
// 自動投稿の途中で終了したものは、確認欄に戻す。そのBotの番号を返す
export function recover() {
  if (db.getSetting('comfy_dir')) db.movePictures(comfyTool()); // 「設定」で接続していたころのものを、外部ツールに移す
  const ids = db.lostAuto().map((p) => { db.moveProposal(p.id, ['auto'], 'waiting', '', '', { ...JSON.parse(p.args), why: '途中でアプリが終了しました' }); return p.bot_id; });
  for (const p of db.lostProposals()) db.moveProposal(p.id, ['running'], 'failed', `処理の途中でアプリが終了しました。完了している可能性もあるため、先に${kindOf(p.kind).place}を確認してください`);
  return ids;
}
