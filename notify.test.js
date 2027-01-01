// お知らせの中身、送り直し、秘密の扱いを確かめる（本物のSlackとDiscordには送らない）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'notify-test-'));
let broken = false;
mock.module('./secret.js', { namedExports: { lock: async (s) => 'L' + Buffer.from(s).toString('base64'), unlock: async (s) => { if (broken) throw new Error('x'); return Buffer.from(s.slice(1), 'base64').toString(); } } });
let answer = async () => null; const chat = async (_s, _t, o) => answer(o);
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat, tools: true } } } });
mock.module('./tools.js', { namedExports: { canDraw: () => true, records() {}, settings() {}, can: () => '', recover() {}, record: () => '', label: (p) => '記事の確認：' + p.args.title, gate: async () => ({ proposals: [], close() {} }) } });
const db = await import('./db.js'), n = await import('./notify.js'), bots = await import('./bots.js'), jobs = await import('./jobs.js');
Object.assign(n.timing, { waits: [5, 5], gap: 1 });
const S = 'https://hooks.slack.com/services/T0/B0/secretS', D = 'https://discord.com/api/webhooks/12/secret-D';
let sent = [], reply = () => new Response('ok');
globalThis.fetch = async (url, o) => { sent.push({ url, ...JSON.parse(o.body) }); return reply(sent.length); };
const settle = async () => { for (let i = 0, c = -1; i < 40 && (c !== sent.length || i < 5); i++) { c = sent.length; await new Promise((r) => setTimeout(r, 25)); } };
const texts = () => sent.filter((s) => s.url === S).map((s) => s.text);

test('正しいURLだけを、届いてから、読めない形で保存する', async () => {
  for (const [k, u] of [['slack', D], ['discord', S], ['slack', 'http://hooks.slack.com/services/T0/B0/x'], ['slack', 'https://hooks.slack.com.evil.com/services/T0/B0/x'], ['discord', 'https://discord.com/api/webhooks/1/a?x=1'], ['slack', 'https://a@hooks.slack.com/services/T0/B0/x'], ['__proto__', S], ['slack', undefined]]) await assert.rejects(n.connect(k, u));
  assert.equal(sent.length, 0);
  reply = () => new Response('no_service', { status: 404 });
  await assert.rejects(n.connect('slack', S), (e) => /無効/.test(e.message) && !e.message.includes('secret')); assert.equal(n.state().services.slack.on, false);
  reply = () => new Response(null, { status: 204 });
  await n.connect('slack', ` ${S} `); await n.connect('discord', D);
  assert.ok(n.state().services.slack.on && n.state().services.discord.on); assert.doesNotMatch(db.getSetting('notify_slack') + JSON.stringify(n.state()), /secret/);
});
test('両方に1通ずつ。呼び出しや飾りとして働かせない', async () => {
  sent = []; n.tell('review', '見出し', '@everyone <!channel>\n**a** & ' + 'あ'.repeat(80)); await settle();
  assert.equal(sent.length, 2); const d = sent.find((s) => s.url === D);
  assert.match(texts()[0], /^【見出し】@everyone &lt;!channel&gt; \*\*a\*\* &amp; あ+…$/);
  assert.deepEqual([d.allowed_mentions, d.flags], [{ parse: [] }, 4]); assert.match(d.content, /\\<!channel\\> \\\*\\\*a/);
});
test('公開した記事のURLは、飾りの記号を変えずに付ける。URLでないものは付けない', async () => {
  sent = []; n.tell('auto', '公開', 'a_b', 'https://x.example/?p=2&a_b=1'); n.tell('auto', '公開', 'c', 'javascript:alert(1)'); await settle();
  assert.deepEqual(texts(), ['【公開】a_b\nhttps://x.example/?p=2&amp;a_b=1', '【公開】c']); assert.equal(sent.find((s) => s.url === D).content, '【公開】a\\_b\nhttps://x.example/?p=2&a_b=1');
});
test('種類ごとにオフにできる。どれか1つがオンなら1通だけ', async () => {
  n.setTopic('trouble', false); n.setTopic('trouble', false); assert.equal(db.getSetting('notify_off'), 'trouble'); assert.throws(() => n.setTopic('x', true));
  sent = []; n.tell('trouble', 'a', 'b'); n.tell(['trouble', 'schedule'], 'c', 'd'); await settle(); assert.deepEqual(texts(), ['【c】d']);
  n.setTopic('trouble', true); assert.ok(n.state().topics.trouble);
});
test('一時的な失敗は送り直し、直らないものは理由を残す', async () => {
  n.disconnect('discord'); sent = []; reply = (i) => (i === 1 ? new Response('', { status: 503 }) : i === 2 ? new Response('', { status: 429, headers: { 'retry-after': '0.01' } }) : new Response('ok'));
  n.tell('review', 'a', '1'); n.tell('review', 'a', '2'); await settle(); assert.deepEqual(texts(), ['【a】1', '【a】1', '【a】1', '【a】2']); assert.equal(n.state().services.slack.error, '');
  sent = []; reply = () => new Response('', { status: 410 }); n.tell('review', 'a', '3'); await settle(); assert.equal(sent.length, 1); assert.match(n.state().services.slack.error, /無効/);
  sent = []; reply = () => { throw new TypeError(S); }; n.tell('review', 'a', '4'); await settle(); assert.equal(sent.length, 3); assert.match(n.state().services.slack.error, /^Slackに接続できませんでした$/);
  reply = () => new Response('ok'); await n.test('slack'); assert.equal(n.state().services.slack.error, ''); await assert.rejects(n.test('discord'), /接続していません/);
});
test('Botとスケジュールから、本文を入れずに知らせる', async () => {
  const id = db.createBot({ name: '記者', role: 'r', ai: 'claude', icon: null }), idle = async () => { while (db.getBot(id).status === 'thinking') await new Promise((r) => setTimeout(r, 5)); await settle(); };
  answer = async () => '秘密の本文'; sent = []; bots.message(id, '秘密の質問'); await idle(); assert.deepEqual(texts(), [], 'ふつうの返事では知らせない');
  bots.post(id, 'job', '秘密の依頼', null, '朝の下書き'); await idle(); assert.deepEqual(texts(), ['【スケジュールの結果が届きました】記者・朝の下書き']);
  sent = []; answer = async () => { throw new Error('秘密の理由'); }; bots.post(id, 'job', 'x', null, ''); await idle(); bots.message(id, 'y'); await idle();
  assert.deepEqual(texts(), ['【スケジュールが失敗しました】記者', '【Botが停止しました】記者']);
  sent = []; answer = () => new Promise(() => {}); bots.post(id, 'job', 'x', null, 'z'); bots.stop(id); await settle(); assert.deepEqual(texts(), [], '自分で止めたときは知らせない');
});
test('確認欄は、題名だけを1通で知らせる。オフなら知らせない', async () => {
  const tool = db.addTool({ kind: 'wordpress', name: 'ブログ', url: 'https://x.example/', login: 'a', secret: 's' });
  const id = db.createBot({ name: '記者', role: 'r', ai: 'claude', icon: null, tools: JSON.stringify([tool]) }), idle = async () => { while (db.getBot(id).status === 'thinking') await new Promise((r) => setTimeout(r, 5)); await settle(); };
  db.updateBot(id, { tools: JSON.stringify([tool]) });
  answer = async (o) => { o.gate.proposals.push({ tool_id: tool, action: 'save_draft', args: { title: '冬の点検', body: '秘密の本文' } }); return '秘密'; };
  sent = []; bots.message(id, 'x'); await idle(); assert.deepEqual(texts(), ['【OKを待っています】記者・記事の確認：冬の点検']);
  n.setTopic('propose', false); sent = []; bots.message(id, 'x'); await idle(); assert.deepEqual(texts(), []); n.setTopic('propose', true);
});
test('コマンドのスケジュールも、結果の設定に合わせて知らせる', { skip: process.platform !== 'win32' }, async () => {
  const id = db.createBot({ name: '係', role: 'r', ai: 'claude', icon: null }), sched = { type: 'week', time: '09:00', days: '1111111' };
  for (const [title, command, notify] of [['成功する', 'echo himitsu', 'always'], ['静か', 'echo x', 'fail'], ['失敗する', 'exit 3', 'fail']]) jobs.save(id, { kind: 'run', title, command, cwd: tmpdir(), minutes: 5, read: 'never', notify, sched }, true);
  sent = []; const list = db.listJobs(id); const real = Date.now;
  jobs.tick(real()); for (const j of list) db.updateJob(j.id, { next_at: real() - 1 });
  const base = real(); jobs.tick(base + 40_000); jobs.tick(base + 80_000);
  for (let i = 0; i < 600 && (jobs.view(id).some((j) => j.running) || i < 5); i++) await new Promise((r) => setTimeout(r, 25)); await settle();
  assert.deepEqual(texts().sort(), ['【スケジュール：失敗】失敗する', '【スケジュール：成功】成功する']);
});
test('保存したURLが戻せないときは、つなぎ直すよう知らせる', async () => {
  await n.connect('slack', 'https://hooks.slack.com/services/T0/B0/other'); broken = true; sent = []; n.tell('review', 'a', 'b'); await settle(); assert.equal(sent.length, 0); assert.match(n.state().services.slack.error, /もう一度接続/); broken = false;
  n.disconnect('slack'); assert.equal(db.getSetting('notify_slack'), ''); n.tell('review', 'a', 'b'); await settle(); assert.equal(sent.length, 0);
});
