// AIの部分だけ偽物に差し替えて、流れとGitの取り込みを確かめる
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'room-test-'));
let maker, checker, prompts = [], requests = [];
const make = async (t, prompt, report) => {
  prompts.push(prompt); report.usage({ fresh: 100, cached: 50, output: 10 });
  report.limits([{ minutes: 300, percent: 12, resetsAt: 1 }]);
  return maker(t, prompt);
};
let checkedNotes; const check = async (t, talk) => { requests.push(talk); checkedNotes = t.notes; return checker(t, talk); };
const told = []; mock.module('./notify.js', { namedExports: { tell: (...a) => told.push(a) } });
mock.module('./agents.js', { namedExports: { MEMBERS: {
  claude: { name: 'Claude', make },
  codex: { name: 'Codex', check, limits: async () => [{ minutes: 43200, percent: 4, resetsAt: 1 }] },
  agy: { name: 'Antigravity', make, check },
} } });
const db = await import('./db.js');
const git = await import('./git.js');
const flow = await import('./flow.js');
git.ensurePractice();
const repo = git.listProjects()[0].path;
for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '1']]) execFileSync('git', a, { cwd: repo });

let n = 0;
const write = async (t) => { appendFileSync(path.join(t.worktree, `f${t.id}.txt`), `${++n}\n`); return { text: '作りました', session: 's' }; };
const start = (f = 'review') => { prompts = []; const id = db.createTask({ title: 't', project: repo, maker: 'claude', checker: f === 'solo' ? '' : 'codex' }); db.say(id, 'user', '依頼', true); flow.pump(); return id; };
async function until(id, s) {
  for (let i = 0; i < 400; i++) { if (db.getTask(id).status === s) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(`${s} にならない: ${db.getTask(id).status} ${JSON.stringify(db.getMessages(id))}`);
}
const whos = (id) => db.getMessages(id).map((m) => m.who).join(' ');

test('プロジェクトの「毎回伝えること」が、作成担当とレビュー担当に渡る', async () => {
  const p = db.getProject(db.addProject(repo));
  assert.equal(p.name, '練習用');
  db.updateProject(p.id, { name: 'れんしゅう', notes: '日本語で書く' });
  let c = 0; maker = write; checker = async () => { if (c++) return { verdict: 'ok', message: 'よし' }; db.updateProject(p.id, { name: 'れんしゅう', notes: '英語で書く' }); return { verdict: 'fix', message: '直して' }; };
  const id = start(); await until(id, 'waiting');
  assert.match(prompts[0], /毎回守ること[\s\S]*日本語で書く[\s\S]*依頼主から/);
  assert.match(prompts[1], /英語で書く/); assert.equal(checkedNotes, '英語で書く');
  assert.equal(db.listTasks().find((t) => t.id === id).project_name, 'れんしゅう');
  db.removeProject(p.id);
  assert.equal(db.getTask(id).notes, ''); assert.equal(db.listTasks().find((t) => t.id === id).project_id, null);
  assert.equal(db.addProject(repo.toUpperCase()), p.id, '大文字小文字が違っても同じフォルダ');
  assert.equal(db.getProject(p.id).notes, '英語で書く');
  db.updateProject(p.id, { name: '練習用', notes: '' });
});
test('スキルの手順が、作成担当とレビュー担当に渡る', async () => {
  maker = write; checker = async () => ({ verdict: 'ok', message: 'OK' }); prompts = []; requests = [];
  const id = db.createTask({ title: 't', project: repo, maker: 'claude', checker: 'codex' });
  db.say(id, 'user', '直して', true, { name: '点検', body: '表を見る' }); flow.pump(); await until(id, 'waiting');
  assert.match(prompts[0], /スキル「点検」[\s\S]*表を見る[\s\S]*直して/); assert.match(requests[0], /表を見る/);
  flow.message(id, 'もう一度'); await until(id, 'waiting'); assert.doesNotMatch(prompts.at(-1), /表を見る/);
});
test('指摘→直し→OK→取り込み', async () => {
  let c = 0; maker = write; checker = async () => (c++ ? { verdict: 'ok', message: 'よし' } : { verdict: 'fix', message: 'ここを直して' });
  const id = start(); await until(id, 'waiting');
  assert.equal(whos(id), 'user claude codex claude codex');
  assert.match(prompts[1], /レビュー担当Codexから[\s\S]*ここを直して/);
  assert.ok(!existsSync(path.join(repo, `f${id}.txt`)), 'OK前に元のフォルダを変えない');
  const wt = db.getTask(id).worktree;
  await flow.approve(id);
  assert.equal(db.getTask(id).status, 'done');
  assert.ok(existsSync(path.join(repo, `f${id}.txt`)));
  assert.ok(!existsSync(wt));
});
test('直しは2回で打ち切る', async () => {
  maker = write; checker = async () => ({ verdict: 'fix', message: 'まだ' });
  const id = start(); await until(id, 'waiting');
  assert.equal(prompts.length, 3);
  assert.match(db.getMessages(id).at(-1).text, /上限/);
  await flow.approve(id);
});
test('Codexが判断を求めたら、往復せずに依頼主を待つ', async () => {
  maker = write; checker = async () => ({ verdict: 'ask', message: 'どちらにしますか' });
  const id = start(); await until(id, 'waiting');
  assert.equal(whos(id), 'user claude codex system');
  await flow.approve(id);
});
test('失敗しても依頼は消えず、再開できる', async () => {
  maker = async () => { throw new Error('使用量の上限'); };
  const id = start('solo'); await until(id, 'failed');
  maker = write; flow.retry(id); await until(id, 'waiting');
  assert.match(prompts[1], /依頼/);
  await flow.approve(id);
});
test('止めたあと、遅れて届いた結果で状態が変わらない', async () => {
  let release; maker = (t) => new Promise((r) => { release = () => r(write(t)); });
  const id = start('solo');
  while (!release) await new Promise((r) => setTimeout(r, 10));
  flow.stop(id); release(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(db.getTask(id).status, 'stopped');
});
test('止めた直後に再開しても動く', async () => {
  let release; maker = (t) => new Promise((r) => { release = () => r(write(t)); });
  const id = start('solo');
  while (!release) await new Promise((r) => setTimeout(r, 10));
  flow.stop(id); flow.retry(id); maker = write; release();
  await until(id, 'waiting'); await flow.approve(id);
});
test('作業中に届いた指示を続けて反映する', async () => {
  let release; maker = (t) => new Promise((r) => { release = () => r(write(t)); });
  const id = start('solo');
  while (!release) await new Promise((r) => setTimeout(r, 10));
  flow.message(id, '追加のお願い'); maker = write; release();
  await until(id, 'waiting');
  assert.match(prompts[1], /追加のお願い/);
  await flow.approve(id);
});
test('元のフォルダに未コミットの変更があれば取り込まない', async () => {
  maker = write; const id = start('solo'); await until(id, 'waiting');
  const f = path.join(repo, 'README.md'), before = readFileSync(f, 'utf8');
  writeFileSync(f, before + '編集中');
  await flow.approve(id);
  assert.equal(db.getTask(id).status, 'waiting');
  assert.equal(readFileSync(f, 'utf8'), before + '編集中');
  writeFileSync(f, before);
});
test('3件まで同時に動き、4件目は待つ', async () => {
  const go = []; maker = (t) => new Promise((r) => go.push(() => r(write(t))));
  const ids = [start('solo'), start('solo'), start('solo'), start('solo')];
  for (let i = 0; go.length < 3 && i < 400; i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(ids.map((i) => db.getTask(i).status), ['working', 'working', 'working', 'queued']);
  maker = write; go.forEach((f) => f());
  for (const i of ids) await until(i, 'waiting');
  await Promise.all(ids.map((i) => flow.approve(i))); // 同時にOKを押しても全部入る
  for (const i of ids) { assert.equal(db.getTask(i).status, 'done'); assert.ok(existsSync(path.join(repo, `f${i}.txt`))); }
});
test('変更が重なったら、合わせてから確認待ちに戻る', async () => {
  const put = (s) => async (t) => { writeFileSync(path.join(t.worktree, 'same.txt'), s); return { text: 'ok', session: 's' }; };
  maker = put('A\n'); const a = start('solo'); await until(a, 'waiting');
  // aの取り込み前に始めたことにするため、bも先に作っておく
  maker = put('B\n'); checker = async () => ({ verdict: 'ok', message: 'よし' });
  const b = start('review'); await until(b, 'waiting');
  await flow.approve(a);
  maker = async () => ({ text: '直したつもり', session: 's' }); // 印を残したまま返す
  await flow.approve(b); await until(b, 'failed');
  assert.equal(readFileSync(path.join(repo, 'same.txt'), 'utf8').trim(), 'A');
  maker = put('A\nB\n'); flow.retry(b); await until(b, 'waiting');
  assert.match(prompts.at(-1), /same\.txt/);
  assert.match(requests.at(-1), /進行係[\s\S]*same\.txt/);
  await flow.approve(b);
  assert.equal(db.getTask(b).status, 'done');
  assert.equal(readFileSync(path.join(repo, 'same.txt'), 'utf8').replace(/\r/g, ''), 'A\nB\n');
});
test('使用量が記録される（失敗した回も含む）', async () => {
  const sum = () => db.usageSummary().today.find((u) => u.who === 'claude').fresh;
  const before = sum();
  maker = async () => { throw new Error('失敗'); };
  const id = start('solo'); await until(id, 'failed');
  assert.equal(sum(), before + 100);
  const { limits, tasks } = db.usageSummary();
  assert.deepEqual(limits.map((l) => [l.who, l.minutes, l.percent]), [['claude', 300, 12], ['codex', 43200, 4]]);
  assert.ok(tasks.length > 1);
});
test('担当を入れ替えても、名乗りと流れが合う', async () => {
  maker = write; checker = async () => ({ verdict: 'ok', message: 'よし' });
  const id = db.createTask({ title: 't', project: repo, maker: 'agy', checker: 'codex' });
  db.say(id, 'user', '依頼', true); flow.pump(); await until(id, 'waiting');
  assert.equal(whos(id), 'user agy codex');
  assert.match(requests.at(-1), /作成担当Antigravity/);
});
after(() => mock.reset());
test('お知らせは、確認待ちと停止のときに1回ずつ。自分で止めたときと、OKのあとは知らせない', async () => {
  maker = write; checker = async () => ({ verdict: 'ok', message: 'よし' }); told.length = 0;
  const a = start(); await until(a, 'waiting'); assert.deepEqual(told, [['review', 'タスクが確認待ちです', 't']]);
  await flow.approve(a); assert.equal(told.length, 1);
  maker = async () => { throw new Error('秘密の理由'); }; const b = start(); await until(b, 'failed'); assert.deepEqual(told.slice(1), [['trouble', 'タスクが停止しました', 't']]);
  let go; maker = () => new Promise((_, no) => { go = no; }); const c = start(); while (!go) await new Promise((r) => setTimeout(r, 10));
  flow.stop(c); go(new Error('x')); await new Promise((r) => setTimeout(r, 50)); assert.equal(told.length, 2);
});
test('作成担当の提案は、返信から外して確認欄に回す', async () => {
  let c = 0; maker = async (t) => ({ ...(await write(t)), text: '直しました\n【覚える】見出しを付ける' }); checker = async () => (c++ ? { verdict: 'ok', message: 'OK' } : { verdict: 'fix', message: '直して' });
  const id = start(); await until(id, 'waiting');
  assert.match(prompts[0], /【覚える】守ること/); assert.doesNotMatch(prompts[1], /【覚える】/, 'レビュー担当の指摘は覚えない');
  assert.equal(db.getMessages(id).find((m) => m.who === 'claude').text, '直しました');
  const list = db.roomRules('t' + id); assert.deepEqual(list.map((r) => [r.text, r.status]), [['見出しを付ける', 'waiting']]);
  const rules = await import('./rules.js'); rules.act({ id: list[0].id, action: 'save' }); prompts = []; const next = start(); await until(next, 'waiting');
  assert.match(prompts[0], /毎回守ること[\s\S]*- 見出しを付ける/); assert.match(checkedNotes, /見出しを付ける/);
  rules.act({ id: list[0].id, action: 'remove' });
});
