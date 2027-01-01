// 偽のWordPressと、本物のMCPサーバー・窓口をつないで確かめる（AIは使わない）
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeWp } from './testkit/fakewp.js';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'tools-test-'));
const db = await import('./db.js');
const tools = await import('./tools.js');
const { blocks } = await import('./wpserver.js');
const { gateArgs } = await import('./agents.js');
const opt = { skip: process.platform !== 'win32' };
let wp, id, bot;
const args = { title: '冬の点検', body: '## 準備\n本文<script>' };
before(async () => { wp = await fakeWp(); bot = db.createBot({ name: 'b', role: 'r', ai: 'claude', icon: null }); });
after(() => wp.close());
const rpc = (g, method, params, headers = {}) => fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
const call = async (g, name, a) => (await (await rpc(g, 'tools/call', { name, arguments: a })).json()).result;

test('登録はログインを確かめてから。パスワードはそのまま保存せず、一覧にも出さない', opt, async () => {
  const good = { kind: 'wordpress', name: 'ブログ', url: wp.url, login: 'editor', password: 'abcd efgh' };
  await assert.rejects(tools.add({ ...good, password: 'ちがう' }), /ログインできませんでした/);
  wp.seen.lost = true; await assert.rejects(tools.add(good), /ログイン情報をWordPressに渡していません[\s\S]*「パーマリンク」で「投稿名」/); wp.seen.lost = false;
  await assert.rejects(tools.add({ ...good, url: wp.url + 'moved/' }), /転送先: https:\/\/other\.example/);
  assert.equal(db.listTools().length, 0);
  ({ id } = await tools.add(good));
  assert.doesNotMatch(JSON.stringify(db.listTools()), /secret|abcd/);
  assert.doesNotMatch(db.getTool(id).secret, /abcd/);
  for (const f of ['room.db', 'room.db-wal']) assert.ok(!readFileSync(path.join(process.env.ROOM_DATA, f)).includes('abcd efgh'), f);
});
test('住所の扱い', () => {
  assert.equal(tools.siteUrl('www.example.com/wp-admin/'), 'https://www.example.com/');
  assert.equal(tools.siteUrl('https://example.com/blog'), 'https://example.com/blog/');
  for (const u of ['http://example.com', 'https://a:b@example.com', 'ftp://example.com', '']) assert.throws(() => tools.siteUrl(u), undefined, u);
});
test('AIには決めた道具だけを見せ、読む操作は通し、保存は預かるだけ', opt, async () => {
  const g = await tools.gate([db.getTool(id)]);
  try {
    const { result } = await (await rpc(g, 'tools/list')).json();
    assert.deepEqual(result.tools.map((t) => t.name).sort(), [`t${id}_list_posts`, `t${id}_read_post`, `t${id}_save_draft`]);
    assert.match((await call(g, `t${id}_list_posts`, {})).content[0].text, /公開 ／ 2026-12-01 ／ バイクの冬支度 – 入門/);
    const post = (await call(g, `t${id}_read_post`, { id: 1 })).content[0].text;
    assert.match(post, /バッテリーを外します/); assert.doesNotMatch(post, /bad\(\)/);
    const n = wp.posts.length;
    assert.match((await call(g, `t${id}_save_draft`, args)).content[0].text, /まだ保存も公開もされていません/);
    for (const name of ['check_login', `t${id}_check_login`, 'save_draft', 'publish_post', `t${id}_publish_post`, `t${id}_delete_post`]) assert.ok((await call(g, name, args)).isError, name);
    assert.ok((await call(g, `t${id}_save_draft`, { title: '', body: 'a' })).isError);
    assert.equal(wp.posts.length, n); assert.equal(g.proposals.length, 1);
    assert.equal((await rpc(g, 'tools/list', {}, { authorization: 'Bearer x' })).status, 403);
    assert.equal((await rpc(g, 'tools/list', {}, { origin: 'http://evil.example' })).status, 403);
    db.propose(bot, g.proposals[0], '確認');
  } finally { g.close(); }
  await assert.rejects(rpc(g, 'ping'));
});
test('OKで1回だけ、必ず下書きとして保存する', opt, async () => {
  const [p] = db.listProposals(bot), n = wp.posts.length;
  await assert.rejects(tools.decide(bot + 1, p.id, 'ok'), /見つかりません/);
  const both = await Promise.allSettled([tools.decide(bot, p.id, 'ok'), tools.decide(bot, p.id, 'ok')]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(wp.posts.length, n + 1); assert.equal(wp.posts.at(-1).status, 'draft');
  assert.match(wp.posts.at(-1).content.rendered, /本文&lt;script&gt;/);
  const [q] = db.listProposals(bot);
  assert.equal(q.status, 'done'); assert.match(q.link, /wp-admin\/post\.php\?post=\d+&action=edit$/);
  await assert.rejects(tools.decide(bot, p.id, 'cancel'), /すでに完了しています/);
});
test('公開と予約は、依頼主が選んだときだけ。日時はUTCで渡し、近すぎる予約は断る', opt, async () => {
  const add = () => { db.propose(bot, { tool_id: id, action: 'save_draft', args }, 'x'); return db.listProposals(bot).at(-1).id; }, now = () => db.listProposals(bot).at(-1);
  const a = add(); await tools.decide(bot, a, 'ok', { how: 'publish' }); assert.equal(wp.posts.at(-1).status, 'publish'); assert.match(tools.record(now()), /実行済み（公開した）/); assert.equal(now().link, 'http://x/?p=2');
  const b = add(), n = wp.posts.length, at = Math.ceil(Date.now() / 60_000) * 60_000 + 3_600_000;
  for (const c of [{ how: 'future' }, { how: 'future', at: Date.now() + 60_000 }, { how: 'future', at: Date.now() - 1 }, { how: 'future', at: '2030' }, { how: 'future', at: Date.now() + 400 * 86_400_000 }, { how: 'delete' }, { how: 'constructor' }]) await assert.rejects(tools.decide(bot, b, 'ok', c));
  assert.equal(now().status, 'waiting'); assert.equal(wp.posts.length, n);
  await tools.decide(bot, b, 'ok', { how: 'future', at }); assert.equal(wp.posts.at(-1).status, 'future'); assert.equal(Date.parse(wp.posts.at(-1).date_gmt + 'Z'), at);
  assert.match(tools.record(now()), /公開を予約した/); assert.match(now().link, /action=edit$/);
  const poor = await fakeWp({ publisher: false }), pid = (await tools.add({ kind: 'wordpress', name: '寄稿', url: poor.url, login: 'editor', password: 'abcd efgh' })).id;
  db.propose(bot, { tool_id: pid, action: 'save_draft', args }, 'x'); const c = now().id;
  await tools.decide(bot, c, 'ok', { how: 'publish' }); assert.equal(now().status, 'failed'); assert.match(now().result, /公開する権限がありません/);
  await tools.decide(bot, c, 'ok'); assert.equal(now().status, 'done'); assert.equal(now().args.how, undefined); assert.equal(poor.posts.at(-1).status, 'draft');
  poor.close(); tools.remove(pid);
});
test('キャンセルしたもの、切断した後のものは保存しない', opt, async () => {
  const n = wp.posts.length;
  db.propose(bot, { tool_id: id, action: 'save_draft', args }, 'a'); db.propose(bot, { tool_id: id, action: 'save_draft', args }, 'b');
  const [a, b] = db.listProposals(bot).slice(-2);
  await tools.decide(bot, a.id, 'cancel'); await assert.rejects(tools.decide(bot, a.id, 'ok'), /すでに完了しています/);
  tools.remove(id);
  await assert.rejects(tools.decide(bot, b.id, 'ok'), /切断/);
  assert.equal(db.listProposals(bot).at(-1).status, 'cancelled'); assert.equal(wp.posts.length, n);
  assert.equal(db.listTools().length, 0);
});
test('本文をWordPressのブロックにする', () => {
  const h = blocks('# 大\n段落1\n2行目\n\n- **太字**\n- [店](https://a.example/?x="1)\n1. 順番\n\n3.5リットル\n**強調**から始まる');
  assert.match(h, /<h2 class="wp-block-heading">大<\/h2>/); assert.match(h, /<p>段落1<br>2行目<\/p>/);
  assert.match(h, /<li><strong>太字<\/strong><\/li>/); assert.match(h, /href="https:\/\/a\.example\/\?x=&quot;1"/);
  assert.match(h, /<ol class="wp-block-list">/); assert.match(h, /<p>3\.5リットル<br><strong>強調<\/strong>から始まる<\/p>/);
});
test('合言葉は、AIを動かすコマンドに載せない', () => {
  const a = gateArgs({ url: 'http://127.0.0.1:1/', token: 'himitsu', names: ['t1_x'] }).join(' ');
  assert.doesNotMatch(a, /himitsu/); assert.match(a, /mcp__kagero__t1_x/); assert.deepEqual(gateArgs(null), []);
});
