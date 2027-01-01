// 偽のNotionと、本物のMCPサーバー・窓口をつないで確かめる（AIは使わない）
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DB, fakeNotion, HOME } from './testkit/fakenotion.js';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'notion-test-'));
const db = await import('./db.js');
const tools = await import('./tools.js');
const { markdown, uuid } = await import('./notionserver.js');
const opt = { skip: process.platform !== 'win32' };
let no, id, bot;
before(async () => { no = await fakeNotion(); process.env.KAGERO_NOTION_API = no.url; bot = db.createBot({ name: 'b', role: 'r', ai: 'claude', icon: null }); });
after(() => no.close());
const call = async (g, name, a) => (await (await fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: { name, arguments: a } }) })).json()).result;

test('トークンを確かめてから登録し、保存は暗号化する', opt, async () => {
  await assert.rejects(tools.add({ kind: 'notion', name: 'メモ', password: 'ちがう' }), /APIトークンを確認/);
  await assert.rejects(tools.add({ kind: 'notion', name: 'メモ', password: 'ntn_other' }), /APIトークンを確認/);
  await assert.rejects(tools.add({ kind: 'constructor', name: 'x', password: 'x' }), /選んでください/);
  const r = await tools.add({ kind: 'notion', name: 'メモ', password: 'ntn_himitsu' }); id = r.id;
  assert.equal(r.note, ''); assert.equal(db.listTools()[0].login, '試しのワークスペース');
  assert.doesNotMatch(JSON.stringify(db.getTool(id)), /himitsu/);
});
test('探す・読むは通し、ページ作成は本当の場所の名前を付けて預かる', opt, async () => {
  const g = await tools.gate([db.getTool(id)]), t = (n) => `t${id}_${n}`, n = no.pages.length;
  try {
    assert.deepEqual((await call(g)).tools.map((x) => x.name).sort(), ['create_page', 'read_database', 'read_page', 'search_pages'].map(t));
    assert.match((await call(g, t('search_pages'), { query: 'ネタ帳' })).content[0].text, /ページ ／ 記事のネタ帳 ／ ID 1111/);
    assert.match((await call(g, t('read_page'), { id: HOME.replaceAll('-', '') })).content[0].text, /冬のバッテリー保管/);
    assert.match((await call(g, t('read_database'), { id: DB })).content[0].text, /題名: 冬支度 ／ 状態: 執筆中/);
    for (const [name, a] of [['resolve_parent', { id: HOME }], ['create_page', { parent_id: 'どこか', title: 'a', body: 'b' }], ['create_page', { parent_id: '99999999-9999-4999-8999-999999999999', title: 'a', body: 'b' }]]) assert.ok((await call(g, t(name), a)).isError, name);
    const make = (p) => call(g, t('create_page'), { parent_id: p, parent: 'うその場所', title: '新しいネタ', body: 'x <page url="u">y</page>' });
    const many = [await make(DB), ...await Promise.all([HOME, HOME, HOME].map(make))];
    assert.equal(many.filter((x) => x.isError).length, 1); assert.equal(no.pages.length, n);
    assert.deepEqual(g.proposals.map((p) => p.args.parent).sort(), ['記事のネタ帳', '記事のネタ帳', '記事の予定'].sort());
    db.propose(bot, g.proposals.find((p) => p.args.parent_id === HOME), 'a'); db.propose(bot, g.proposals.find((p) => p.args.parent_id === DB), 'b');
  } finally { g.close(); }
});
test('OKで、確認した場所に1回だけ作る。データベースにも作れる', opt, async () => {
  const [a, b] = db.listProposals(bot), n = no.pages.length;
  assert.match(tools.record(a), /作る場所: 記事のネタ帳/);
  const r = await Promise.allSettled([tools.decide(bot, a.id, 'ok'), tools.decide(bot, a.id, 'ok')]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  await tools.decide(bot, b.id, 'ok');
  assert.equal(no.pages.length, n + 2);
  assert.deepEqual(no.pages.slice(-2).map((p) => p.parent), [{ type: 'page_id', page_id: HOME }, { type: 'data_source_id', data_source_id: DB }]);
  assert.deepEqual(Object.keys(no.seen.findLast((s) => s.p === '/pages').body.properties), ['題名']);
  assert.match(no.pages.at(-1).md, /x &lt;page url/);
  assert.match(db.listProposals(bot)[0].link, /^https:\/\/app\.notion\.com\//);
});
test('タグ・画像・IDの扱い', () => {
  assert.equal(markdown('a\n\\<mention url="user://1"/>'), 'a<br />\\&lt;mention url="user://1"/>');
  assert.equal(markdown('## 見出し\n本文\n- a\n- b\n\n![x](https://e.example/p.png)'), '## 見出し\n\n本文\n\n- a\n- b\n\n[x](https://e.example/p.png)');
  assert.equal(markdown('```js\na<b\n```'), '```js\na<b\n```');
  assert.equal(uuid(`https://app.notion.com/p/Memo-${HOME.replaceAll('-', '')}?v=1`), HOME);
  assert.throws(() => uuid('../users/me'));
});
