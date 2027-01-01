// Gitが入っていないPCのつもりで、ふつうのフォルダの依頼から「元に戻す」までを確かめる（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'copy-test-'));
process.env.ROOM_DATA = path.join(root, 'data'); process.env.ROOM_MAX_FILES = '30';
for (const k of Object.keys(process.env)) if (/^path$/i.test(k)) process.env[k] = 'C:\\Windows\\System32'; // gitを見つけられなくする
let maker; const prompts = [], diffs = [];
mock.module('./agents.js', { namedExports: { MEMBERS: {
  claude: { name: 'Claude', make: async (t, p) => { prompts.push(p); await maker(t.worktree); return { text: '作りました', session: 's' }; } },
  codex: { name: 'Codex', check: async (t, talk, diff) => { diffs.push(diff); return { verdict: 'ok', message: 'よし' }; } },
} } });
const db = await import('./db.js'), flow = await import('./flow.js'), work = await import('./work.js'), git = await import('./git.js');
const { run } = await import('./proc.js');

let n = 0;
function folder(files) { const d = path.join(root, 'f' + ++n); for (const [k, v] of Object.entries(files)) set(d, k, v); return d; }
const set = (d, k, v) => { mkdirSync(path.dirname(path.join(d, k)), { recursive: true }); writeFileSync(path.join(d, k), v); };
const get = (d, k) => readFileSync(path.join(d, k), 'utf8');
const files = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => path.relative(d, path.join(x.parentPath, x.name)).replaceAll('\\', '/')).sort();
const last = (id) => db.getMessages(id).at(-1).text;
async function until(id, s) { for (let i = 0; i < 400; i++) { if (db.getTask(id).status === s) return id; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`${s} にならない: ${last(id)}`); }
async function start(project, fn, s = 'waiting') { maker = fn; const id = db.createTask({ title: 't', project, maker: 'claude', checker: 'codex' }); db.say(id, 'user', '依頼', true); flow.pump(); return until(id, s); }

test('Gitがなくても、依頼→確認→OK→元に戻す が通る', async () => {
  await assert.rejects(run('git', ['--version']), /起動できません/);
  git.ensurePractice(); assert.ok(existsSync(path.join(process.env.ROOM_DATA, 'practice', 'README.md')));
  const d = folder({ '企画/案.txt': '一\r\n二\r\n三\r\n', 'old.txt': 'x', 'same.bin': Buffer.from([0, 1, 2]) });
  assert.equal(await work.checkProject(d.replaceAll('\\', '/') + '/'), d);
  const id = await start(d, (w) => { set(w, '企画/案.txt', '一\r\n二の改\r\n三\r\n'); set(w, '新しい/メモ.txt', 'こんにちは\n'); rmSync(path.join(w, 'old.txt')); });
  assert.equal(get(d, '企画/案.txt'), '一\r\n二\r\n三\r\n', 'OK前は変えない'); assert.ok(!existsSync(path.join(d, '新しい')));
  assert.match(diffs.at(-1), /-二\n\+二の改/); assert.match(diffs.at(-1), /\+こんにちは/);
  const t = db.getTask(id);
  assert.deepEqual((await work.status(d, t)).files.map((f) => f.mark + f.name), ['Dold.txt', 'M企画/案.txt', 'A新しい/メモ.txt']);
  await flow.approve(id);
  assert.equal(db.getTask(id).status, 'done'); assert.match(last(id), /元に戻す/);
  assert.deepEqual(files(d), ['same.bin', '企画/案.txt', '新しい/メモ.txt']); assert.equal(get(d, '企画/案.txt'), '一\r\n二の改\r\n三\r\n');
  assert.deepEqual(readdirSync(path.join(process.env.ROOM_DATA, 'worktrees')), []);
  await flow.undo(id);
  assert.deepEqual(files(d), ['old.txt', 'same.bin', '企画/案.txt']); assert.equal(get(d, '企画/案.txt'), '一\r\n二\r\n三\r\n'); assert.equal(get(d, 'old.txt'), 'x');
  assert.equal(db.getTask(id).undo, 2); await assert.rejects(flow.undo(id), /戻せません/);
});
test('取り込んだ後に本人が直したら、元に戻すを断る', async () => {
  const d = folder({ 'a.txt': '1', 'b.txt': '1' }), id = await start(d, (w) => { set(w, 'a.txt', '2'); set(w, 'b.txt', '2'); });
  await flow.approve(id); set(d, 'b.txt', '本人');
  await assert.rejects(flow.undo(id), /b\.txt/);
  assert.equal(get(d, 'a.txt') + get(d, 'b.txt'), '2本人'); assert.equal(db.getTask(id).undo, 1);
});
test('作業中に本人が同じファイルを直したら、上書きせずに合わせ直す', async () => {
  const d = folder({ 'a.txt': '1\n', 'b.txt': '1\n' }), id = await start(d, (w) => set(w, 'a.txt', '1\nAI\n'));
  set(d, 'a.txt', '本人\n1\n'); set(d, 'b.txt', '別の直し\n');
  maker = (w) => { assert.equal(get(w, 'a.txt'), '本人\n1\n'); assert.equal(get(w, 'b.txt'), '別の直し\n'); set(w, 'a.txt', '本人\n1\nAI\n'); };
  await flow.approve(id); assert.equal(get(d, 'a.txt'), '本人\n1\n');
  await until(id, 'waiting');
  assert.match(prompts.at(-1), /進行係[\s\S]*a\.txt[\s\S]*\+AI/);
  assert.deepEqual((await work.status(d, db.getTask(id))).files, [{ mark: 'M', name: 'a.txt' }]);
  await flow.approve(id);
  assert.equal(get(d, 'a.txt'), '本人\n1\nAI\n'); assert.equal(get(d, 'b.txt'), '別の直し\n');
});
test('途中で書けないファイルがあれば、全部を元のままにする', async () => {
  const d = folder({ 'a.txt': '1', 'b.txt': '1' }), id = await start(d, (w) => { set(w, 'a.txt', '2'); set(w, 'b.txt', '2'); set(w, 'c.txt', '2'); });
  const { chmodSync } = await import('node:fs');
  chmodSync(path.join(d, 'b.txt'), 0o444); // 読み取り専用
  await flow.approve(id);
  assert.equal(db.getTask(id).status, 'waiting'); assert.match(last(id), /「b\.txt」を書き換えられません[\s\S]*変えていません/);
  assert.deepEqual(files(d).map((f) => get(d, f)), ['1', '1']);
  chmodSync(path.join(d, 'b.txt'), 0o666); await flow.approve(id);
  assert.deepEqual(files(d).map((f) => get(d, f)), ['2', '2', '2']);
  await flow.undo(id); assert.deepEqual(files(d).map((f) => get(d, f)), ['1', '1']);
});
test('取り込みの途中で落ちても、やり直せて元にも戻せる', async () => {
  const d = folder({ 'a.txt': '1', 'b.txt': '1' }), id = await start(d, (w) => { set(w, 'a.txt', '2'); set(w, 'b.txt', '2'); });
  const { createHash } = await import('node:crypto'), after = createHash('sha256').update('2').digest('hex'), u = path.join(process.env.ROOM_DATA, 'undo', 'task-' + id);
  set(u, 'list.json', JSON.stringify([{ name: 'a.txt', mark: 'M', after }, { name: 'b.txt', mark: 'M', after }])); set(u, 'before/a.txt', '1'); set(u, 'before/b.txt', '1');
  set(d, 'a.txt', '2');
  await flow.approve(id); assert.equal(get(d, 'a.txt') + get(d, 'b.txt'), '22');
  await flow.undo(id); assert.equal(get(d, 'a.txt') + get(d, 'b.txt'), '11');
});
test('鍵のファイルとリンクの先は、見せないし書かない', async () => {
  const out = folder({ 'o.txt': 'そと' }), d = folder({ 'a.txt': '1', '.env': 'KEY=1', 'sub/id_rsa': 'k', 'node_modules/x.js': 'x' });
  symlinkSync(out, path.join(d, 'link'), 'junction');
  let id = await start(d, (w) => { assert.deepEqual(files(w), ['a.txt']); set(w, 'link/evil.txt', 'x'); });
  assert.match(db.getMessages(id)[1].text, /\.env、sub\/id_rsa/);
  await flow.approve(id); assert.match(last(id), /リンクを通る/); assert.deepEqual(files(out), ['o.txt']);
  id = await start(d, (w) => set(w, '.env', 'KEY=2'));
  await flow.approve(id); assert.match(last(id), /取り込めません/); assert.equal(get(d, '.env'), 'KEY=1');
});
test('取り込んだ後に時刻だけ変わったものは戻せる。大きすぎるフォルダと、Kagero自身は断る', async () => {
  const d = folder({ 'a.txt': '1' }), id = await start(d, (w) => { set(w, 'a.txt', '2'); });
  const when = new Date(5000); await flow.approve(id); assert.equal(get(d, 'a.txt'), '2'); utimesSync(path.join(d, 'a.txt'), when, when);
  await flow.undo(id); assert.equal(get(d, 'a.txt'), '1');
  await assert.rejects(work.checkProject(folder(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [i + '.txt', ''])))), /大きすぎます/);
  await assert.rejects(work.checkProject(root), /Kageroのデータ/);
  await assert.rejects(work.checkProject(path.join(d, 'a.txt')), /フォルダを選んで/);
});
