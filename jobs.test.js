// スケジュールの時刻計算と、時刻が来たときの動きを確かめる（AIは偽物、時計は手で進める）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'jobs-test-'));
const calls = [];
let answer = async () => '下書きです';
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat: async (system, talk) => { calls.push({ system, talk }); return answer(); } } } } });
const db = await import('./db.js');
const bots = await import('./bots.js');
const jobs = await import('./jobs.js');
const EVERY = '1111111', week = (time, days = EVERY) => ({ type: 'week', time, days }), MIN = 60_000, DAY = 1440 * MIN;
const make = () => bots.create({ name: '記者', role: 'ブログ担当', ai: 'claude' });
const nap = (n) => new Promise((r) => setTimeout(r, n));
// 返事が全部終わるまで待つ（混んでいるPCでも落ちないように）
const settle = async () => { await nap(20); for (let i = 0; i < 200 && db.listBots().some((b) => b.status === 'thinking'); i++) await nap(10); };
const texts = (id) => db.getBotMessages(id).map((m) => `${m.who}:${m.text}`);
const awake = (t) => { for (let x = t - 60_000; x < t; x += 10_000) jobs.tick(x); jobs.tick(t); }; // 動き続けている状態で時刻tを迎える
const unread = (id) => db.listBots().find((b) => b.id === id).unread;

test('次の時刻を曜日に合わせて決める', () => {
  const sat = new Date(2026, 11, 26, 10, 0).getTime(); // 土曜
  const at = (...a) => new Date(jobs.nextAt(week(...a), sat)).toString();
  assert.equal(at('05:00', EVERY), new Date(2026, 11, 27, 5, 0).toString());
  assert.equal(at('23:30', EVERY), new Date(2026, 11, 26, 23, 30).toString());
  assert.equal(at('05:00', '0111110'), new Date(2026, 11, 28, 5, 0).toString());
  assert.equal(at('09:00', '0000001'), new Date(2027, 0, 2, 9, 0).toString());
  assert.equal(at('10:00', EVERY), new Date(2026, 11, 27, 10, 0).toString());
});
test('時刻が来ると1回だけ作り、新着になる。読むと消える', async () => {
  const id = make();
  jobs.save(id, { sched: week('05:00'), prompt: '記事を書く' });
  const due = db.listJobs(id)[0].next_at;
  awake(due - 10_000); await settle();
  assert.deepEqual(texts(id), []);
  jobs.tick(due); jobs.tick(due + 10_000); await settle();
  assert.deepEqual(texts(id), ['job:記事を書く', 'bot:下書きです']);
  assert.match(calls.at(-1).system, /自動で始まったタスク/);
  assert.deepEqual(calls.at(-1).talk, [{ who: 'user', text: '記事を書く' }]);
  assert.equal(new Date(db.listJobs(id)[0].next_at).getDate(), new Date(due + DAY).getDate());
  assert.equal(unread(id), 1);
  db.markSeen(id, db.getBotMessages(id).at(-1).id);
  assert.equal(unread(id), 0);
  bots.message(id, 'ありがとう'); await settle();
  assert.doesNotMatch(calls.at(-1).system, /自動で始まったタスク/);
  jobs.act(id, { id: db.listJobs(id)[0].id, action: 'delete' });
});
test('何日も止まっていたら、少し待ってから1回だけ作る', async () => {
  const id = make();
  jobs.save(id, { sched: week('05:00'), prompt: '記事' });
  const wake = db.listJobs(id)[0].next_at + 3 * DAY + 90 * MIN;
  jobs.tick(wake); await settle();
  assert.deepEqual(texts(id), []);
  awake(wake + 2 * MIN); await settle();
  assert.equal(texts(id).filter((t) => t.startsWith('job:')).length, 1);
  assert.match(texts(id)[0], /^system:.*停止していたため/);
  assert.ok(db.listJobs(id)[0].next_at > wake);
  jobs.act(id, { id: db.listJobs(id)[0].id, action: 'delete' });
});
test('休み中と、一覧から外したBotは動かない。会話中なら続けて作る', async () => {
  const [a, b, c] = [make(), make(), make()];
  for (const id of [a, b, c]) jobs.save(id, { sched: week('06:00'), prompt: 'タスク' });
  const due = db.listJobs(a)[0].next_at;
  jobs.act(a, { id: db.listJobs(a)[0].id, action: 'pause' });
  bots.remove(b);
  let go; answer = () => new Promise((r) => { go = () => r('返事'); });
  bots.message(c, '話し中'); awake(due + 10 * DAY); 
  answer = async () => '下書き'; go(); await settle();
  assert.deepEqual(texts(a), []); assert.deepEqual(texts(b), []);
  assert.equal(texts(c).at(-1), 'bot:下書き'); assert.equal(db.getBot(c).status, 'idle');
});
test('失敗は新着として知らせ、もう一度できる', async () => {
  const id = make();
  jobs.save(id, { sched: week('06:00'), prompt: 'タスク' });
  answer = async () => { throw new Error('上限です'); };
  jobs.act(id, { id: db.listJobs(id)[0].id, action: 'run' }); await settle();
  assert.equal(db.getBot(id).status, 'failed'); assert.equal(unread(id), 1);
  answer = async () => 'できました'; bots.retry(id); await settle();
  assert.match(calls.at(-1).system, /自動で始まったタスク/);
  assert.equal(texts(id).at(-1), 'bot:できました');
});
test('おかしな登録と、ほかのBotのタスクへの操作は断る', () => {
  const id = make(), other = make(), ok = { sched: week('05:00'), prompt: 'x' };
  for (const o of [{ sched: week('25:00') }, { sched: week() }, { sched: week('05:00', '0000000') }, { sched: week('05:00', '1') }, { sched: { type: 'every', minutes: 1 } }, { sched: { type: 'month', day: 32, time: '05:00' } }, { sched: { type: 'once', at: Date.now() - 1 } }, { sched: undefined }, { prompt: ' ' }]) assert.throws(() => jobs.save(id, { ...ok, ...o }));
  jobs.save(id, ok);
  const job = db.listJobs(id)[0].id;
  assert.throws(() => jobs.act(other, { id: job, action: 'delete' }));
  assert.throws(() => jobs.save(other, { ...ok, id: job }));
  for (let i = 1; i < 20; i++) jobs.save(id, ok);
  assert.throws(() => jobs.save(id, ok), /20個まで/);
});
