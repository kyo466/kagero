// スキルの保存と、AIへの渡り方を確かめる（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'skills-test-'));
let answer = async () => '返事'; const calls = [];
const chat = async (system, talk, report) => { calls.push({ system, talk }); report.usage({ fresh: 1, cached: 0, output: 1 }); return answer(report); };
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat, make: 1 }, codex: { name: 'Codex', check: 1 } } } });
const db = await import('./db.js'), bots = await import('./bots.js'), jobs = await import('./jobs.js'), skills = await import('./skills.js');
const make = () => bots.create({ name: 'b', role: 'r', ai: 'claude' });
async function talk(id, text, skill) {
  bots.message(id, text, skill);
  for (let i = 0; i < 200 && db.getBot(id).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
  return calls.at(-1).talk;
}
const has = (list, s) => list.filter((m) => m.text.includes(s)).length;

test('保存・変更・削除と、おかしな入力', () => {
  const id = skills.save({ name: ' 記事の書き方 ', hint: 'ブログ', body: '1. 調べる' });
  assert.equal(db.getSkill(id).name, '記事の書き方');
  for (const b of [{ name: '', body: 'x' }, { name: 'a/b', body: 'x' }, { name: 'a', body: ' ' }, { name: 'a', body: 'x'.repeat(8001) }, { name: '記事の書き方', body: 'x' }, { id: 999, name: 'a', body: 'x' }]) assert.throws(() => skills.save(b));
  skills.save({ id, name: '記事の書き方', body: '2. 書く' }); assert.equal(db.getSkill(id).body, '2. 書く');
  skills.remove(id); assert.equal(db.listSkills().length, 0); assert.throws(() => skills.pick(id), /見つかりません/); assert.equal(skills.pick(''), null);
  skills.save({ name: '記事の書き方', body: 'x' });
});
test('選んだときの手順がBotに渡り、後で直しても過去の発言は変わらない', async () => {
  const s = skills.save({ name: '要約', body: '手順A' }), id = make();
  let t = await talk(id, 'これを要約して', skills.pick(s));
  assert.match(t[0].text, /スキル「要約」[\s\S]*手順A[\s\S]*これを要約して/);
  skills.save({ id: s, name: '要約', body: '手順B' });
  t = await talk(id, 'もっと短く'); assert.equal(has(t, '手順A'), 1); assert.equal(has(t, '手順B'), 0);
  t = await talk(id, '別の文も', skills.pick(s)); assert.equal(has(t, '手順A'), 0, '古い手順は名前だけ'); assert.equal(has(t, '手順B'), 1);
  for (let i = 0; i < 4; i++) t = await talk(id, 'つづき');
  assert.equal(has(t, '手順B'), 1); t = await talk(id, 'さらに'); assert.equal(has(t, '手順B'), 0, 'いつまでも送り続けない');
  assert.equal(has(t, '（スキル「要約」を使用）'), 2);
  const shown = db.showBotMessages(id)[0]; assert.equal(shown.skill, '要約'); assert.ok(!('steps' in shown));
});
test('スケジュールは最新の手順で動き、使用中のスキルは消せない', async () => {
  const s = skills.save({ name: '朝の報告', body: '旧' }), id = make(), sched = { type: 'week', time: '05:00', days: '1111111' };
  jobs.save(id, { sched, skill: s }); assert.equal(db.listJobs(id)[0].prompt, skills.JUST);
  skills.save({ id: s, name: '朝の報告', body: '新しい手順' });
  jobs.act(id, { id: db.listJobs(id)[0].id, action: 'run' });
  for (let i = 0; i < 200 && db.getBot(id).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(has(calls.at(-1).talk, '新しい手順'), 1);
  assert.throws(() => skills.remove(s), /使用中/);
  jobs.save(id, { id: db.listJobs(id)[0].id, sched, prompt: 'x' }); skills.remove(s);
  assert.throws(() => jobs.save(id, { sched, prompt: 'x', skill: s }), /見つかりません/);
});
test('会話から下書きを作る。保存はしない', async () => {
  const id = make(), n = db.listSkills().length;
  await assert.rejects(skills.draft('bot', id, () => {}), /まだありません/);
  await talk(id, '集客の案を出して');
  answer = async () => '**名前**: 案/出し\n使う場面: 企画のとき\n手順:\n1. 聞く\n2. 出す';
  assert.deepEqual(await skills.draft('bot', id, () => {}), { name: '案・出し', hint: '企画のとき', body: '1. 聞く\n2. 出す' });
  assert.match(calls.at(-1).talk[0].text, /集客の案/); assert.equal(db.listSkills().length, n);
  assert.equal(skills.parse('形が違う返事').body, '形が違う返事');
  let go; answer = () => new Promise((r) => { go = r; });
  const a = skills.draft('bot', id, () => {}); await assert.rejects(skills.draft('bot', id, () => {}), /作成中/); go('x'); await a;
  const t = db.createTask({ title: 't', project: 'C:\\x', maker: 'claude', checker: 'codex' }); db.say(t, 'user', '直して', true, { name: 'n', body: '手順T' }); db.say(t, 'claude', '直しました');
  answer = async () => '名前: タスク\n手順:\nやる'; assert.equal((await skills.draft('task', t, () => {})).body, 'やる');
  assert.equal(db.pendingMessages(t)[0].steps.body, '手順T');
});
