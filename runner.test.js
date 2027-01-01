// 本物のPowerShellでコマンドを動かし、結果の扱いを確かめる（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'runner-test-'));
process.env.ROOM_DATA = path.join(root, 'data');
const calls = []; let answer = '判定: 異常\n原因はこれです';
const chat = async (system, talk) => { calls.push(talk[0].text); if (answer instanceof Error) throw answer; return answer; };
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat }, gemma: { name: 'g', chat } } } });
const db = await import('./db.js'), bots = await import('./bots.js'), jobs = await import('./jobs.js');
const { decode } = await import('./runner.js');
const every = (minutes) => ({ type: 'every', minutes });
const make = (o = {}, ai = 'claude') => {
  const bot = bots.create({ name: '係', role: 'r', ai });
  jobs.save(bot, { kind: 'run', title: '点検', sched: every(60), command: 'Write-Output "こんにちは"', cwd: root, minutes: 5, read: 'never', notify: 'fail', ...o }, true);
  return { bot, job: db.listJobs(bot)[0].id };
};
const texts = (bot) => db.getBotMessages(bot).map((m) => `${m.who}:${m.text}`);
async function run({ bot, job }, action = 'run') {
  jobs.act(bot, { id: job, action });
  for (let i = 0; i < 400 && jobs.view(bot)[0].running; i++) await new Promise((r) => setTimeout(r, 50));
  return db.listRuns(job)[0];
}
const auto = async (x) => { // 時計から動いたのと同じ形で1回動かす
  db.updateJob(x.job, { next_at: 1, enabled: 1 });
  const t = Date.now(); jobs.tick(t); for (let i = 1; i <= 5; i++) jobs.tick(t + i * 10_000);
  for (let i = 0; i < 400 && jobs.view(x.bot)[0].running; i++) await new Promise((r) => setTimeout(r, 50));
  return db.listRuns(x.job)[0];
};

test('間隔・毎月・1回だけの次の時刻', () => {
  const at = (s, ...d) => new Date(jobs.nextAt(s, new Date(...d).getTime())).toString();
  assert.equal(at(every(15), 2026, 11, 26, 10, 7), new Date(2026, 11, 26, 10, 15).toString());
  assert.equal(at(every(720), 2026, 11, 26, 12, 0), new Date(2026, 11, 27, 0, 0).toString());
  assert.equal(at({ type: 'month', day: 31, time: '05:00' }, 2027, 1, 1), new Date(2027, 1, 28, 5, 0).toString());
  assert.equal(at({ type: 'month', day: 1, time: '05:00' }, 2026, 11, 26), new Date(2027, 0, 1, 5, 0).toString());
  assert.equal(jobs.nextAt({ type: 'once', at: 5 }, 10), undefined);
});
test('日本語の出力と、失敗の終了コードが分かる', async () => {
  const r = await run(make());
  assert.deepEqual([r.status, r.code, r.output], ['ok', 0, 'こんにちは']);
  const [a, b, c] = await Promise.all([make({ command: 'cmd /c exit 3' }), make({ command: 'Get-Item C:\\ない場所\nWrite-Output 続き' }), make({ command: 'Write-Output (Get-Location).Path' })].map((x) => run(x)));
  assert.deepEqual([a.status, a.code], ['fail', 3]);
  assert.equal(b.status, 'fail'); assert.doesNotMatch(b.output, /続き$/);
  assert.equal(c.output.toLowerCase(), root.toLowerCase());
  assert.equal(decode(Buffer.from([0x82, 0xa0, 10, 0xe3, 0x81, 0x84])), 'あ\nい');
});
test('成功は静かに記録し、同じ失敗は1回だけ知らせ、直ったら復旧を知らせる', async () => {
  const x = make({ command: `if (Test-Path bad.txt) { throw "壊れた" }; "よい"`, read: 'fail' });
  await auto(x); assert.deepEqual(texts(x.bot), []);
  const { writeFileSync, rmSync } = await import('node:fs');
  writeFileSync(path.join(root, 'bad.txt'), ''); calls.length = 0;
  await auto(x); await auto(x);
  assert.equal(calls.length, 1); assert.match(calls[0], /壊れた/);
  assert.equal(texts(x.bot).length, 2); assert.match(texts(x.bot)[0], /^run:失敗：点検/); assert.equal(texts(x.bot)[1], 'bot:原因はこれです');
  assert.equal(db.listBots().find((b) => b.id === x.bot).unread, 1);
  db.updateJob(x.job, { alerted_at: Date.now() - 21 * 3_600_000 });
  await auto(x); assert.equal(calls.length, 2);
  rmSync(path.join(root, 'bad.txt'));
  await auto(x); assert.match(texts(x.bot).at(-1), /^run:復旧：点検/);
  const n = texts(x.bot).length; await auto(x); assert.equal(texts(x.bot).length, n);
});
test('毎回読むときは、成功でもAIが異常と判断すれば知らせる', async () => {
  const x = make({ read: 'always', prompt: '容量を見て' });
  answer = '判定: 正常\n問題ありません'; assert.equal((await auto(x)).status, 'ok'); assert.deepEqual(texts(x.bot), []);
  assert.match(calls.at(-1), /容量を見て/);
  answer = '**判定: 異常**\n残りわずかです'; assert.equal((await auto(x)).status, 'bad'); assert.equal(texts(x.bot).at(-1), 'bot:残りわずかです');
  answer = new Error('上限です'); const y = make({ read: 'always' });
  await auto(y); assert.match(texts(y.bot).at(-1), /^system:AIが結果を確認できませんでした: 上限です/);
  answer = '判定: 異常\nx';
});
test('重ねて動かさず、止めると本当に終わる', async () => {
  const x = make({ command: 'Start-Sleep 20; Set-Content late.txt x' });
  jobs.act(x.bot, { id: x.job, action: 'run' });
  assert.throws(() => jobs.act(x.bot, { id: x.job, action: 'run' }), /実行中です/);
  await new Promise((r) => setTimeout(r, 600));
  const t = Date.now(); jobs.act(x.bot, { id: x.job, action: 'stop' });
  for (let i = 0; i < 200 && jobs.view(x.bot)[0].running; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(Date.now() - t < 8000); assert.equal(db.listRuns(x.job)[0].status, 'stopped');
  assert.ok(!existsSync(path.join(root, 'late.txt')));
});
test('コマンドの登録・変更・削除はPCだけ。枠を使いすぎる間隔は断る', () => {
  const x = make(), b = { kind: 'run', title: 't', sched: every(5), command: 'x', cwd: root, minutes: 5, read: 'fail', notify: 'fail' };
  assert.throws(() => jobs.save(x.bot, b, false), /PCの画面/);
  assert.throws(() => jobs.save(x.bot, { id: x.job, kind: 'ask', sched: every(60), prompt: 'x' }, false), /PCの画面/);
  assert.throws(() => jobs.act(x.bot, { id: x.job, action: 'delete' }, false), /PCの画面/);
  jobs.save(x.bot, b, true);
  assert.throws(() => jobs.save(x.bot, { ...b, read: 'always' }, true), /1時間以上/);
  assert.throws(() => jobs.save(x.bot, { kind: 'ask', sched: every(5), prompt: 'x' }), /1時間以上/);
  for (const o of [{ cwd: 'C:\\ない' }, { title: '' }, { command: ' ' }, { minutes: 999 }, { read: 'x' }]) assert.throws(() => jobs.save(x.bot, { ...b, ...o }, true));
});
test('1回だけのタスクは、動いたら終わる', async () => {
  const bot = bots.create({ name: 'b', role: 'r', ai: 'claude' });
  jobs.save(bot, { kind: 'ask', sched: { type: 'once', at: Date.now() + 60_000 }, prompt: 'x' });
  const job = db.listJobs(bot)[0].id;
  db.updateJob(job, { sched: JSON.stringify({ type: 'once', at: 1 }) }); // 時刻が来たことにする
  await auto({ bot, job });
  assert.equal(db.listJobs(bot)[0].enabled, 0);
  assert.throws(() => jobs.act(bot, { id: db.listJobs(bot)[0].id, action: 'resume' }), /過ぎています/);
});
