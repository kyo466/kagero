// Kageroの記録を、選んだBotだけに見せる（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'records-test-'));
let seen = null; const M = {};
const rpc = async (g, method, params) => (await (await fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
const chat = async (system, talk, report) => { seen = { system, tools: report.gate && (await rpc(report.gate, 'tools/list')).tools.map((t) => t.name), waiting: report.gate && (await rpc(report.gate, 'tools/call', { name: 't0_search_talk', arguments: { words: '合言葉' } })).content[0].text }; return '返事'; };
Object.assign(M, { claude: { name: 'Claude', chat, make: 1, tools: true }, gemma: { name: 'gemma4', chat } });
mock.module('./agents.js', { namedExports: { MEMBERS: M } });
const db = await import('./db.js'), bots = await import('./bots.js'), { client, READ } = await import('./records.js');
const make = (o = {}) => bots.create({ name: 'b', role: 'r', ai: 'claude', ...o });
const ask = async (id, n, a) => (await client(db.getBot(id)).call(n, a)).text;
async function talk(id, text) { bots.message(id, text); for (let i = 0; i < 300 && db.getBot(id).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5)); return seen; }
const P = db.addProject('C:\\p'), Q = db.addProject('C:\\q');

test('オンにしたClaudeのBotだけに、見る道具が渡る', async () => {
  const off = make(), on = make({ records: true }), g = make({ ai: 'gemma', records: true });
  assert.equal(db.getBot(off).records, 0, '最初はオフ'); assert.equal(db.getBot(g).records, 0);
  let s = await talk(off, 'やあ'); assert.ok(!s.tools); assert.match(s.system, /「Kageroの記録を見る」をオン/);
  db.botSay(off, 'user', '前の合言葉は山'); s = await talk(on, '合言葉は何だった？');
  assert.deepEqual(s.tools, READ.map((n) => 't0_' + n)); assert.match(s.waiting, /前の合言葉は山/); assert.doesNotMatch(s.waiting, /何だった/, '今の質問そのものは出さない');
  bots.edit(on, { name: 'b', role: 'r', ai: 'claude', records: false }); assert.ok(!(await talk(on, 'やあ')).tools);
  bots.edit(on, { name: 'b', role: 'r', ai: 'claude', records: true }); bots.edit(on, { name: 'b', role: 'r', ai: 'gemma' }); assert.equal(db.getBot(on).records, 0);
});
test('プロジェクトのBotは、そのプロジェクトの分だけを見る', async () => {
  const all = make({ records: true }), a = make({ name: 'A係', project_id: P, records: true }), b = make({ name: 'B係', project_id: Q });
  const t1 = db.createTask({ title: 'チラシ', project: 'C:\\p', maker: 'claude' }), t2 = db.createTask({ title: '看板', project: 'C:\\q', maker: 'claude' });
  db.say(t1, 'user', '集客のチラシ'); db.say(t2, 'user', '集客の看板'); db.botSay(b, 'bot', '集客の写真'); db.updateTask(t2, { status: 'waiting' });
  assert.match(await ask(all, 'search_talk', { words: '集客' }), /写真[\s\S]*看板[\s\S]*チラシ/);
  const mine = await ask(a, 'search_talk', { words: '集客' }); assert.match(mine, /チラシ/); assert.doesNotMatch(mine, /看板|写真/);
  assert.doesNotMatch(await ask(a, 'list_tasks'), /看板/); assert.match(await ask(all, 'list_tasks', { status: 'active' }), /確認待ち ／ 看板/);
  assert.match(await ask(all, 'list_waiting'), /タスク ／ t\d+ ／ 確認待ち ／ 看板/); assert.match(await ask(a, 'list_waiting'), /ありません/);
  await assert.rejects(ask(a, 'read_talk', { room: 't' + t2 }), /見つかりません/); await assert.rejects(ask(a, 'read_talk', { room: 'b' + b }), /見つかりません/);
  assert.match(await ask(all, 'read_talk', { room: 't' + t2 }), /集客の看板/); assert.match(await ask(a, 'list_bots'), /A係（あなた）/); assert.doesNotMatch(await ask(a, 'list_bots'), /B係/);
  assert.doesNotMatch(await ask(a, 'usage'), /B係|看板/);
  bots.remove(b); assert.doesNotMatch(await ask(all, 'search_talk', { words: '集客' }), /写真/, 'アンインストールしたBotの会話は出さない');
});
test('探し方と、秘密の扱い', async () => {
  const id = make({ records: true }), x = make({ name: '係' });
  db.botSay(x, 'user', '100%の案\nパスワード: abcd1234\n終わり'); db.botSay(x, 'user', '100点の案');
  const r = await ask(id, 'search_talk', { words: '100%' }); assert.match(r, /100%の案/); assert.doesNotMatch(r, /100点|abcd1234/);
  assert.doesNotMatch(await ask(id, 'read_talk', { room: 'b' + x }), /abcd1234/);
  assert.match(await ask(id, 'search_talk', { words: '案 100点' }), /100点/); assert.match(await ask(id, 'search_talk', { words: 'ない言葉' }), /見つかりません/);
  const today = new Date().toLocaleDateString('sv-SE'); assert.match(await ask(id, 'search_talk', { from: today, to: today }), /100点/); assert.match(await ask(id, 'search_talk', { from: '2020-01-01', to: '2020-01-02' }), /見つかりません/);
  for (const a of [{}, { from: '昨日' }]) await assert.rejects(ask(id, 'search_talk', a));
  for (let i = 0; i < 60; i++) db.botSay(x, 'bot', `発言その${i} ` + 'あ'.repeat(3000));
  const list = db.getBotMessages(x), mid = list[20]; const t = await ask(id, 'read_talk', { room: 'b' + x, around: mid.id }); assert.ok(t.includes(mid.text.slice(0, 8)) && t.length < 36_000);
  assert.match(await ask(id, 'read_talk', { room: 'b' + x }), /発言その59 /); await assert.rejects(ask(id, 'read_talk', { room: 'x1' })); await assert.rejects(ask(id, 'toString'));
});
test('予定・確認欄・使用量。コマンドの中身は出さない', async () => {
  const id = make({ records: true, name: '相談役' });
  db.addJob(id, { kind: 'run', title: '朝の点検', prompt: '', command: 'himitsu.ps1', sched: JSON.stringify({ type: 'week', time: '07:00', days: '0111110' }), next_at: Date.now() + 1e6 });
  const s = await ask(id, 'list_schedules'); assert.match(s, /朝の点検 ／ Bot: 相談役 ／ 月・火・水・木・金 07:00 ／ 次回/); assert.doesNotMatch(s, /himitsu/);
  db.proposeRule('b' + id, 1, '敬語で書く'); assert.match(await ask(id, 'list_waiting'), /「覚える」の確認[\s\S]*敬語で書く/);
  db.setLimits('claude', [{ minutes: 300, percent: 12.4, resetsAt: Date.now() + 1e6 }]); db.addBotUsage(id, 'claude', { fresh: 1000, cached: 0, output: 5 });
  assert.match(await ask(id, 'usage'), /Claude 5時間の枠: 12%[\s\S]*今日: Claude 1,005[\s\S]*相談役: 1,005/);
});
