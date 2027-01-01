// 偽のGitHubと、本物のMCPサーバー・窓口をつないで確かめる（AIは使わない）
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeGithub } from './testkit/fakegithub.js';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'github-test-'));
const db = await import('./db.js');
const tools = await import('./tools.js');
const { repoPath, safeText, savePath } = await import('./githubserver.js');
const { leaks } = await import('./hidden.js');
const opt = { skip: process.platform !== 'win32' }, R = 'kyo/kagero-test';
let gh, id, bot;
before(async () => { gh = await fakeGithub(); process.env.KAGERO_GITHUB_API = gh.url; bot = db.createBot({ name: 'b', role: 'r', ai: 'claude', icon: null }); });
after(() => gh.close());
const call = async (g, name, a) => (await (await fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: { name, arguments: a } }) })).json()).result;

test('権限の広い古いトークンは断り、正しいものだけ登録する', opt, async () => {
  await assert.rejects(tools.add({ kind: 'github', name: 'G', password: 'ghp_himitsu' }), /権限が広すぎる/);
  await assert.rejects(tools.add({ kind: 'github', name: 'G', password: 'github_pat_other' }), /有効期限/);
  ({ id } = await tools.add({ kind: 'github', name: 'G', password: 'github_pat_himitsu' }));
  assert.equal(db.listTools()[0].login, 'kyo'); assert.doesNotMatch(JSON.stringify(db.getTool(id)), /himitsu/);
});
test('読む操作は通し、秘密のファイルは見せず、Issueは預かってOKで1回だけ作る', opt, async () => {
  const g = await tools.gate([db.getTool(id)]), t = (n) => `t${id}_${n}`, text = async (n, a) => (await call(g, t(n), a)).content[0].text;
  try {
    assert.deepEqual((await call(g)).tools.map((x) => x.name).sort(), ['create_issue', 'list_commits', 'list_issues', 'list_repos', 'read_file', 'read_issue', 'save_file'].map(t));
    assert.match(await text('list_repos', {}), /kyo\/kagero-test ／ 非公開/);
    assert.match(await text('list_issues', { repo: R }), /#1 ／ Issue ／ 未完了 ／ 保存ボタン[\s\S]*#2 ／ PR/);
    const pr = await text('read_issue', { repo: R, number: 2 }); assert.match(pr, /if \(busy\) return/); assert.doesNotMatch(pr, /himitsu/);
    assert.match(await text('read_file', { repo: R, path: 'app.js' }), /post\(\)/); assert.match(await text('read_file', { repo: R }), /app\.js/);
    assert.match(await text('list_commits', { repo: R }), /abcdef1 ／ 2026-12-01 ／ 最初$/);
    const before_ = gh.seen.length;
    for (const [n, a] of [['read_file', { repo: R, path: '.env' }], ['read_file', { repo: R, path: '../../user' }], ['read_file', { repo: 'kyo/..', path: 'user' }], ['resolve_parent', { id: R }]]) assert.ok((await call(g, t(n), a)).isError, n);
    assert.equal(gh.seen.length, before_);
    assert.ok(!(await call(g, t('create_issue'), { repo: `https://github.com/${R}`, title: 'a', body: '@kyo さん <img src=x>' })).isError);
    assert.ok(!(await call(g, t('create_issue'), { repo: 'kyo/open', title: 'b', body: 'b' })).isError);
    assert.equal(gh.issues.length, 2); assert.match(g.proposals[0].args.parent, /非公開/); assert.match(g.proposals[1].args.parent, /だれでも読めます/);
    db.propose(bot, g.proposals[0], 'a');
  } finally { g.close(); }
  const [p] = db.listProposals(bot); assert.match(tools.record(p), /作る場所: kyo\/kagero-test（非公開）\n/);
  const r = await Promise.allSettled([tools.decide(bot, p.id, 'ok'), tools.decide(bot, p.id, 'ok')]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(gh.issues.length, 3); assert.equal(gh.issues.at(-1).body, '@\u200bkyo さん &lt;img src=x>');
  assert.equal(db.listProposals(bot)[0].link, 'https://github.com/kyo/kagero-test/issues/3');
});
test('ファイルは、非公開のリポジトリにだけ、OKの後に保存する', opt, async () => {
  const other = db.createBot({ name: 'f', role: 'r', ai: 'claude', icon: null }), puts = () => gh.seen.filter((x) => x.method === 'PUT').length;
  const ask = async (a) => { const g = await tools.gate([db.getTool(id)]); try { const r = await call(g, `t${id}_save_file`, a); for (const p of g.proposals) db.propose(other, p, tools.label(p)); return r; } finally { g.close(); } };
  const last = () => db.listProposals(other).at(-1);
  for (const [a, why] of [[{ repo: 'kyo/open', path: 'a.md', content: 'x' }, /非公開/], [{ repo: R, path: 'app.js', content: 'x' }, /だけです/], [{ repo: R, path: '.github/a.md', content: 'x' }, /保存できません/],
    [{ repo: R, path: '../a.md', content: 'x' }, /正しくありません/], [{ repo: R, path: 'a.md', content: 'パスワード: abcd1234' }, /鍵らしい/], [{ repo: R, path: 'a.md', content: ' ' }, /1〜/]]) {
    const r = await ask(a); assert.ok(r.isError, a.path); assert.match(r.content[0].text, why);
  }
  assert.equal(db.listProposals(other).length, 0);
  // 新しいファイル
  assert.ok(!(await ask({ repo: R, path: '/記事/冬の散歩.md', content: '# 冬\r\n本文' })).isError); assert.equal(puts(), 0);
  let p = last(); assert.deepEqual(p.args, { title: '記事/冬の散歩.md', body: '# 冬\n本文\n', repo: R, parent: `${R}（非公開）` });
  assert.match(tools.record(p), /種類: ファイル保存の確認（G）[\s\S]*保存先: kyo/); assert.match(db.getBotMessages(other)[0].text, /^ファイル保存の確認：記事/);
  gh.canWrite.on = false; await tools.decide(other, p.id, 'ok'); assert.match(last().result, /Read and write/);
  gh.canWrite.on = true; gh.repo.private = false; await tools.decide(other, p.id, 'ok'); assert.match(last().result, /非公開/, 'OKを待つ間に公開へ変わったら保存しない');
  gh.repo.private = true; await tools.decide(other, p.id, 'ok'); assert.equal(last().status, 'done'); assert.match(last().link, /^https:\/\/github\.com\/.*\.md$/);
  assert.equal(gh.files['記事/冬の散歩.md'].toString(), '# 冬\n本文\n'); assert.equal(gh.seen.at(-1).body.message, 'Kagero: 記事/冬の散歩.md を保存');
  // 更新。変わるところを見せ、改行とBOMは元の形を保つ
  gh.files['表.csv'] = Buffer.from('\ufeff名前,数\r\nりんご,1\r\n');
  assert.match((await ask({ repo: R, path: '表.csv', content: '名前,数\nりんご,1' })).content[0].text, /同じ内容/);
  await ask({ repo: R, path: '表.csv', content: '名前,数\nりんご,2' }); p = last(); assert.match(p.args.diff, /-りんご,1\n\+りんご,2/); assert.match(tools.record(p), /（更新）/);
  await tools.decide(other, p.id, 'ok'); assert.equal(gh.files['表.csv'].toString(), '\ufeff名前,数\r\nりんご,2\r\n');
  // 確認した後に変わっていたら、上書きしない
  await ask({ repo: R, path: '表.csv', content: 'x' }); gh.files['表.csv'] = Buffer.from('別の人の変更'); await tools.decide(other, last().id, 'ok'); assert.match(last().result, /変更されました/);
  await ask({ repo: R, path: '新.txt', content: 'x' }); gh.files['新.txt'] = Buffer.from('先に作られた'); await tools.decide(other, last().id, 'ok'); assert.match(last().result, /変更されました/);
  assert.equal(gh.files['表.csv'].toString() + gh.files['新.txt'], '別の人の変更先に作られた');
  // 読めないもの、長すぎるものは更新しない
  gh.files['sjis.txt'] = Buffer.from([0x82, 0xa0]); gh.files['long.txt'] = Buffer.from('a'.repeat(40_001));
  assert.match((await ask({ repo: R, path: 'sjis.txt', content: 'x' })).content[0].text, /読み取れない/); assert.match((await ask({ repo: R, path: 'long.txt', content: 'x' })).content[0].text, /長すぎる/);
});
test('保存先の名前と、秘密らしい文字', () => {
  assert.equal(savePath('a//b.MD'), 'a/b.MD');
  for (const v of ['', 'a', 'a.js', 'x/.env.txt', 'a\\b.md', 'a:b.md', 'a /b.md', 'a.md.', 'a\n.md']) assert.throws(() => savePath(v), undefined, v);
  for (const v of ['ghp_' + 'a'.repeat(30), '-----BEGIN RSA PRIVATE KEY-----', 'API_KEY="ab12cd34ef"', 'https://hooks.slack.com/services/T0/B0/x', 'トークン：abc12345']) assert.ok(leaks(v), v);
  for (const v of ['パスワードの管理方法', 'パスワード: 8文字以上にする', 'token: 説明', 'sk-1', '# 冬の散歩']) assert.ok(!leaks(v), v);
});
test('リポジトリ名と本文の扱い', () => {
  assert.equal(repoPath('https://github.com/a/b.git'), '/repos/a/b'); assert.equal(repoPath('a/b.c'), '/repos/a/b.c');
  for (const v of ['a', 'a/..', 'a/b/c', '../x', 'a/b?x', '']) assert.throws(() => repoPath(v), undefined, v);
  assert.equal(safeText('a@b.com ![x](u)\n```js\n<a>@x\n```'), 'a@b.com [x](u)\n```js\n<a>@x\n```');
});
