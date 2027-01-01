// 自動投稿を、偽のWordPressと本物の窓口で通して確かめる（AIと絵は偽物。絵だけは最後に本物でも確かめる）
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { fakeWp } from './testkit/fakewp.js';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'auto-test-'));
const real = await import('./picture.js');
const LONG = '## 準備\n' + '本文です。'.repeat(80), JPG = Buffer.from('ffd8ffe0', 'hex');
let title = '', body = LONG, calls = [], judge = () => '判定: 公開できる', fix = () => '', draw = async () => JPG, write = true, sent = [];
const rpc = (g, args) => fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: (g.names || []).find((n) => /make_image/.test(n)), arguments: args } }) });
let ready = true, off = 0, talks = [], draws = [], paint = async () => PNG, see = () => '判定: 使える', asked = [];
const PNG = Buffer.from('89504e47', 'hex');
const chat = async (sys, talk, o) => {
  const text = talk.at(-1).text; talks.push(talk); calls.push({ sys, text });
  if (/画像生成AIに頼む/.test(sys)) return 'no humans, shop';
  if (/画像生成AIが描いた/.test(sys)) { asked.push(talk.at(-1).files); return see(); }
  if (/アイキャッチ画像/.test(sys) && !/あなたの今の設定/.test(sys)) return '<svg></svg>';
  if (draws.length) await rpc(o.gate, draws.shift());
  if (/指摘がありました/.test(sys)) return fix(text);
  if (write) o.gate?.proposals.push({ tool_id: tool, action: 'save_draft', args: { title, body } });
  return '記事を渡しました';
};
const review = async (sys, talk) => { calls.push({ sys, text: talk[0].text, by: 'codex' }); return judge(talk[0].text); };
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat, tools: true, web: true }, codex: { name: 'Codex', chat: review }, m1: { name: 'Claude小', base: 'claude', chat, tools: true } } } });
mock.module('./picture.js', { namedExports: { svgIn: (s) => s, draw: (...a) => draw(...a) } });
mock.module('./comfy.js', { namedExports: { SIZES: { wide: [1216, 640], landscape: [1216, 832] }, clean: (v) => v, ready: () => ready, state: () => ({ on: true, model: 'm', models: ['m'], error: '' }), connect() {}, disconnect() { off++; }, paint: (...a) => paint(...a) } });
mock.module('./notify.js', { namedExports: { tell: (...a) => sent.push(a) } });
const db = await import('./db.js'), tools = await import('./tools.js'), bots = await import('./bots.js'), { fixed, verdict } = await import('./autopost.js');
const opt = { skip: process.platform !== 'win32' };
let wp, tool, n = 0;
before(async () => { wp = await fakeWp(); if (!opt.skip) ({ id: tool } = await tools.add({ kind: 'wordpress', name: 'ブログ', url: wp.url, login: 'editor', password: 'abcd efgh' })); });
after(() => wp.close());
const make = (more = {}) => bots.create({ name: '記者', role: '役割', ai: 'claude', tools: [tool], auto: { tool, reviewer: 'codex' }, ...more });
const idle = async (id) => { for (let i = 0; i < 3000 && (db.getBot(id).status === 'thinking' || i < 3); i++) await new Promise((r) => setTimeout(r, 5)); };
const last = (id) => db.listProposals(id).at(-1);
async function go(id, from = 'job') { title = `題名${++n}`; calls = []; sent = []; from === 'job' ? bots.post(id, 'job', '記事を書いて', null, '朝') : bots.message(id, '記事を書いて'); await idle(id); return last(id); }

test('設定: 最初はオフ。WordPressを選び、別の会社のAIをレビュー担当にしたときだけオンにできる', opt, () => {
  const id = make({ auto: undefined }); assert.equal(db.getBot(id).auto, '');
  for (const auto of [{ tool, reviewer: 'claude' }, { tool, reviewer: 'm1' }, { tool, reviewer: 'constructor' }, { tool: 99, reviewer: 'codex' }, {}]) assert.throws(() => make({ auto }), /自動投稿/);
  assert.throws(() => make({ tools: [] }), /WordPressを選択/);
  const b = { name: 'x', role: 'r', ai: 'claude' }; bots.edit(id, { ...b, auto: { tool, reviewer: 'codex' } }); assert.match(db.getBot(id).auto, /codex/);
  bots.edit(id, b); assert.match(db.getBot(id).auto, /codex/, '画面が古くて送られてこないときは変えない'); bots.edit(id, { ...b, auto: null }); assert.equal(db.getBot(id).auto, '');
});
test('スケジュールの記事を、レビューし、画像を付けて公開し、URLを1通で知らせる。その日の2本目は確認欄へ', opt, async () => {
  const id = make(), p = await go(id);
  assert.equal(p.status, 'done'); assert.equal(p.args.how, 'publish'); assert.equal(p.args.review, 'Codex');
  const post = wp.posts.at(-1); assert.equal(post.status, 'publish'); assert.equal(post.featured_media, 901); assert.deepEqual(wp.media[0], JPG);
  assert.match(wp.seen.find((s) => s.r === '/wp/v2/media').name, /kagero-\d+\.jpg/); assert.ok(wp.seen.some((s) => s.body?.alt_text === title));
  assert.match(calls[0].sys, /自動投稿がオン/); assert.doesNotMatch(calls[0].sys, /必要な箇所には「（要確認）」/); assert.deepEqual(sent, [['auto', '記事を公開しました', title, 'http://x/?p=2']]);
  assert.equal(db.showBotMessages(id).find((m) => m.who === 'propose').files[0].kind, 'image'); assert.match(tools.record(p), /自動投稿で公開した/);
  const count = wp.posts.length, q = await go(id); assert.equal(q.status, 'waiting'); assert.match(q.args.why, /1日1本/); assert.equal(wp.posts.length, count); assert.equal(calls.length, 1, 'レビューの前に止める'); assert.match(sent[0][1], /見送り/); assert.equal(sent.length, 1);
  await tools.decide(id, p.id, 'back'); assert.equal(post.status, 'draft'); assert.match(tools.record(last(id) && db.listProposals(id)[0]), /下書きに戻した/); await assert.rejects(tools.decide(id, p.id, 'back'), /戻せません/);
  assert.match((await go(id)).args.why, /1日1本/, '戻しても、その日の分は使ったまま');
});
test('自分で話しかけたとき、オフのとき、記事がないときは、公開しない', opt, async () => {
  const count = wp.posts.length, id = make(); let p = await go(id, 'user'); assert.equal(p.status, 'waiting'); assert.equal(p.args.why, undefined); assert.equal(calls.length, 1);
  p = await go(make({ auto: null })); assert.equal(p.status, 'waiting'); assert.equal(calls.length, 1); assert.doesNotMatch(calls[0].sys, /自動投稿がオン/); assert.match(calls[0].sys, /必要な箇所には「（要確認）」/); assert.equal(sent[0][0], 'propose');
  write = false; const quiet = make(); await go(quiet); write = true; assert.equal(last(quiet), undefined); assert.deepEqual(sent.map((s) => s[0]), ['schedule']);
  assert.equal(wp.posts.length, count);
});
test('指摘があれば直し、直したものを公開する。直らなければ確認欄へ', opt, async () => {
  let id = make(); judge = (t) => (/直した/.test(t) ? '**判定: 公開できる**' : '判定: 直す\n- 数字の根拠がない'); fix = () => `題名: 直した${n}\n\n${LONG}`;
  let p = await go(id); assert.equal(p.status, 'done'); assert.equal(p.args.title, `直した${n}`); assert.equal(wp.posts.at(-1).title.rendered, `直した${n}`); assert.match(p.args.review, /1回修正/); assert.match(calls.find((c) => /指摘が/.test(c.sys)).text, /数字の根拠/);
  const count = wp.posts.length; id = make(); judge = () => '判定: 直す\n- だめ'; p = await go(id); assert.equal(p.status, 'waiting'); assert.match(p.args.why, /問題が残りました\n- だめ/); assert.equal(calls.filter((c) => c.by).length, 3);
  id = make(); judge = () => 'よさそう。判定: 公開できる、と思います'; p = await go(id); assert.match(p.args.why, /読み取れません/); assert.equal(wp.posts.length, count); judge = () => '判定: 公開できる';
});
test('ログイン情報が届かなくなっていたら、公開せずに、直し方を伝える', opt, async () => {
  wp.seen.lost = true; const p = await go(make()); wp.seen.lost = false;
  assert.notEqual(p.status, 'done'); assert.match(JSON.stringify(p), /パーマリンク/); assert.equal(calls.length, 1, 'レビューの前に止める');
});
test('自動投稿の記事に、読者に見せない部分があれば、その場で書き直させる。ふつうの文や見出しは止めない', opt, async () => {
  const g = await tools.gate([db.getTool(tool)], tool), h = await tools.gate([db.getTool(tool)]), put = async (x, b) => (await (await fetch(x.url, { method: 'POST', headers: { authorization: 'Bearer ' + x.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: `t${tool}_save_draft`, arguments: { title: 't', body: b } } }) })).json()).result;
  try {
    for (const b of ['## 公開前の確認\n- a', '【タイトル案】\na', 'タイトル案（3つ）\na', '本文（要確認）']) { const r = await put(g, b); assert.ok(r.isError, b); assert.match(r.content[0].text, /もう一度渡して/); }
    assert.equal(g.proposals.length, 0); assert.ok(!(await put(g, '## 公開前の確認を、AIに任せる\nタイトル案を考えるのも楽になります。')).isError); assert.equal(g.proposals.length, 1);
    assert.ok(!(await put(h, '## 公開前の確認\n- a（要確認）')).isError, '自動投稿でなければ、今まで通り');
  } finally { g.close(); h.close(); }
});
test('要確認、鍵、短い、同じ題名、絵が描けないときは公開しない', opt, async () => {
  const count = wp.posts.length;
  for (const [b, why] of [[LONG + '（要確認）', /要確認/], ['## タイトル案\n- a\n\n' + LONG, /「タイトル案」の部分/], [LONG + '\n\n**公開前の確認**\n- a', /公開前の確認/], [LONG + '\n（ここにご自身の体験）', /ここに/], [LONG + '\npassword: abc12345xyz', /鍵/], ['短い', /短すぎ/]]) { body = b; const p = await go(make()); assert.equal(p.status, 'waiting'); assert.match(p.args.why, why); }
  body = LONG; wp.posts.push({ id: 77, status: 'draft', date: '', title: { rendered: `題名${n + 1}！` }, content: { rendered: '' } }); assert.match((await go(make())).args.why, /同じ題名/);
  let tries = 0; draw = async () => { tries++; throw new Error('描けませんでした'); }; const id = make(), p = await go(id); assert.match(p.args.why, /描けません/); assert.equal(tries, 2); draw = async () => JPG;
  assert.equal(wp.posts.length, count + 1);
  await tools.decide(id, p.id, 'ok', { how: 'publish' }); assert.equal(last(id).status, 'done'); assert.equal(last(id).args.why, undefined); assert.equal(wp.posts.at(-1).featured_media, undefined, '画像なしでも、手では公開できる');
});
test('画像を送れなければ公開せず、画像を消せば手で公開できる', opt, async () => {
  const id = make(), count = wp.posts.length; wp.media.fail = true; const p = await go(id);
  assert.equal(p.status, 'failed'); assert.match(p.result, /画像を送れませんでした/); assert.equal(wp.posts.length, count); assert.match(sent[0][1], /失敗/);
  db.dropFile(db.showBotMessages(id).at(-1).files[0].id, id); await tools.decide(id, p.id, 'ok', { how: 'publish' }); assert.equal(last(id).status, 'done'); wp.media.fail = false;
});
test('途中で止める、オフにする、終了する。どれも公開せず、記事は確認欄に残る', opt, async () => {
  const count = wp.posts.length; let id = make(), hold; draw = () => new Promise((_, ng) => { hold = ng; });
  const wait = async () => { hold = null; while (!hold) await new Promise((r) => setTimeout(r, 5)); };
  let g = go(id); await wait(); assert.equal(last(id).status, 'auto'); assert.match(last(id).result, /画像を作って/); bots.stop(id); hold(new Error('x')); await g; await new Promise((r) => setTimeout(r, 30));
  assert.equal(last(id).status, 'waiting'); assert.match(last(id).args.why, /停止/); assert.equal(db.getBot(id).status, 'idle'); assert.equal(sent.length, 0);
  id = make(); draw = async () => { bots.edit(id, { name: 'x', role: 'r', ai: 'claude', auto: null }); return JPG; }; await go(id); assert.match(last(id).args.why, /設定が変わりました/);
  draw = async () => JPG; id = make(); db.updateBot(id, { status: 'thinking' }); db.propose(id, { tool_id: tool, action: 'save_draft', args: { title: 'a', body: LONG } }, 'x', 'auto'); bots.recover(); assert.equal(last(id).status, 'waiting'); assert.equal(db.getBot(id).status, 'idle');
  assert.equal(wp.posts.length, count);
});
test('ComfyUIを選ぶと、描いた絵を見て確かめてから公開する。使えなければ、いつもの図にする', opt, async () => {
  const auto = { tool, reviewer: 'codex', image: 'comfy' }; let from = []; draw = async (v) => { from.push(v); return JPG; };
  let p = await go(make({ auto })); assert.equal(p.status, 'done'); assert.deepEqual(from, [PNG]); assert.equal(asked[0][0].mime, 'image/jpeg'); assert.equal(p.args.plain, undefined);
  from = []; asked = []; see = () => '判定: 使えない\n手が崩れている'; p = await go(make({ auto })); assert.equal(p.status, 'done'); assert.equal(asked.length, 2); assert.equal(from.at(-1), '<svg></svg>'); assert.match(p.args.plain, /シンプルな図/);
  see = () => '判定: 使える'; from = []; paint = async () => { throw new Error('落ちた'); }; p = await go(make({ auto })); assert.equal(p.status, 'done'); assert.deepEqual(from, ['<svg></svg>']); paint = async () => PNG; draw = async () => JPG;
});
test('会話で頼まれた画像は、返事の後に描いて届ける。オンにしたBotだけ', opt, async () => {
  write = false; const pic = (await tools.add({ kind: 'comfy', dir: 'x' })).id, id = make({ auto: null, tools: [pic] }), want = { prompt: 'cat', shape: 'landscape', name: '看板<猫' }; let seen = [];
  paint = async (...a) => { seen.push(a); return PNG; }; draws = [want]; await go(id, 'user');
  const m = db.showBotMessages(id).at(-1); assert.equal(m.text, '「看板猫」ができました。'); assert.equal(m.files[0].kind, 'image'); assert.deepEqual(seen[0].slice(0, 2), ['cat', 'landscape']); assert.match(calls[0].sys, /「ComfyUI」が使えます/); assert.doesNotMatch(calls[0].sys, /保存や作成は、依頼主/);
  await go(id, 'user'); assert.match(talks.at(-1).find((x) => x.who === 'bot' && /看板猫/.test(x.text)).text, /絵の説明: cat/);
  paint = async () => { throw new Error('だめ'); }; draws = [want]; await go(id, 'user'); assert.match(db.showBotMessages(id).at(-1).text, /作れませんでした。だめ/); assert.equal(db.getBot(id).status, 'idle');
  let hold; paint = () => new Promise((_, ng) => { hold = ng; }); draws = [want]; const g = go(id, 'user'); while (!hold) await new Promise((r) => setTimeout(r, 5)); assert.ok(bots.isDrawing(id)); bots.stop(id); hold(new Error('x')); await g; await new Promise((r) => setTimeout(r, 20));
  assert.equal(db.getBot(id).status, 'idle'); assert.match(db.showBotMessages(id).at(-1).text, /画像の作成を停止/); assert.ok(!bots.isDrawing(id));
  const none = make({ auto: null }); await go(none, 'user'); assert.doesNotMatch(calls[0].sys, /「ComfyUI」が使えます/);
  ready = false; await go(id, 'user'); assert.doesNotMatch(calls[0].sys, /「ComfyUI」が使えます/); ready = true;
  // 接続は1つだけ。一覧にモデルを添える。切断すると、選んでいたBotも使えなくなる
  assert.equal((await tools.add({ kind: 'comfy', dir: 'y' })).id, pic); assert.deepEqual(tools.list().find((t) => t.kind === 'comfy').models, ['m']);
  tools.remove(pic); assert.equal(off, 1); await go(id, 'user'); assert.doesNotMatch(calls[0].sys, /「ComfyUI」が使えます/);
  // 「設定」で接続していたころのものを移す。2回動かしても増えない
  db.setSetting('comfy_dir', 'x'); new DatabaseSync(path.join(db.DATA, 'room.db')).exec(`UPDATE bots SET pictures = 1, tools = '[${tool}]' WHERE id = ${id}`); tools.recover(); tools.recover();
  const moved = db.listTools().filter((t) => t.kind === 'comfy'); assert.equal(moved.length, 1); assert.deepEqual(JSON.parse(db.getBot(id).tools), [tool, moved[0].id]); assert.deepEqual(JSON.parse(db.getBot(none).tools).includes(moved[0].id), false); db.setSetting('comfy_dir', ''); write = true; paint = async () => PNG;
});
test('レビューと直した記事の読み取り', () => {
  assert.equal(verdict('公開できる'), null); assert.deepEqual(verdict('判定：直す\n- あ'), { ok: false, points: '- あ' });
  assert.deepEqual(fixed('```md\n**題名:** 冬\n\n## 本文\nあ\n```'), { title: '冬', body: '## 本文\nあ' }); assert.throws(() => fixed('直しました'));
});
test('本物の絵: 図案をJPEGにし、壊れたものは断る', { skip: !existsSync(path.join(import.meta.dirname, 'node_modules/electron/dist/electron.exe')) }, async () => {
  const [a, b] = await Promise.allSettled([real.draw(real.svgIn('```\n<svg viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#06c"/><circle cx="600" cy="300" r="200" fill="#fff"/></svg>```')), real.draw('<svg><g></svg>')]);
  assert.equal(a.value.toString('hex', 0, 3), 'ffd8ff'); assert.equal(a.value.readUInt16BE(a.value.indexOf(Buffer.from('ffc0', 'hex')) + 5), 630); assert.match(b.reason.message, /描けませんでした/); assert.throws(() => real.svgIn('なし'));
});
// 画面に渡せない大きさ（2MB超）の絵も変換できる。絵は、乱数で作った圧縮できないPNG
test('本物の絵: 大きなPNGを、決めた大きさのJPEGにする', { skip: !existsSync(path.join(import.meta.dirname, 'node_modules/electron/dist/electron.exe')) }, async () => {
  const W = 1216, H = 832, raw = randomBytes((W * 3 + 1) * H); for (let y = 0; y < H; y++) raw[y * (W * 3 + 1)] = 0;
  const part = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(d.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); }, head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', deflateSync(raw, { level: 1 })), part('IEND', Buffer.alloc(0))]); assert.ok(png.length > 2_500_000);
  const j = await real.draw(png), i = j.indexOf(Buffer.from('ffc0', 'hex')); assert.deepEqual([j.readUInt16BE(i + 7), j.readUInt16BE(i + 5)], [1200, 630]);
  await assert.rejects(real.draw(Buffer.from('png?')), /画像を作れません/);
});
test('Web検索がオンでも、自動投稿の記事では渡さない', opt, async () => {
  const id = make({ search: true }); await go(id); assert.match(calls[0].sys, /この返事では、Web検索は使えません/); assert.doesNotMatch(calls[0].sys, /「Web検索」を使えます/);
  await go(id, 'user'); assert.match(calls[0].sys, /「Web検索」を使えます/);
});
