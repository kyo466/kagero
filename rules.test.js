// 覚えること。提案・確認・AIへの渡り方を確かめる（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'rules-test-'));
let answer = '返事'; const calls = [];
const chat = async (system, talk) => { calls.push({ system, talk }); return answer; };
mock.module('./agents.js', { namedExports: { MEMBERS: { claude: { name: 'Claude', chat, make: 1 } } } });
const db = await import('./db.js'), bots = await import('./bots.js'), rules = await import('./rules.js');
const make = (project_id = null) => bots.create({ name: 'b', role: 'r', ai: 'claude', project_id });
async function talk(id, text, reply = '返事', from = 'user') {
  answer = reply; bots.post(id, from, text);
  for (let i = 0; i < 200 && db.getBot(id).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
  return calls.at(-1).system;
}
const waiting = (id) => db.roomRules('b' + id).filter((r) => r.status === 'waiting');

test('提案の行だけを抜き出す', () => {
  assert.deepEqual(rules.split('直しました。\n\n【覚える】一文を短くする\n- **【覚える】: 敬語で書く**'), { text: '直しました。', found: ['一文を短くする', '敬語で書く'] });
  const code = '例です\n```\n【覚える】x\n```'; assert.deepEqual(rules.split(code), { text: code, found: [] });
  assert.equal(rules.split('文中の【覚える】は残す').found.length, 0);
});
test('覚えるを押すまでは伝わらず、押すと次から伝わる', async () => {
  const id = make(), other = make();
  assert.match(await talk(id, '次からは一文を短くして', '承知しました。\n【覚える】一文を短くする'), /【覚える】守ること/);
  assert.equal(db.getBotMessages(id).at(-1).text, '承知しました。');
  const [r] = waiting(id); assert.equal(r.text, '一文を短くする'); assert.equal(r.message_id, db.getBotMessages(id).at(-1).id);
  assert.doesNotMatch(await talk(id, 'つづき', '【覚える】一文を短くする。'), /<覚えたこと>/);
  assert.equal(waiting(id).length, 1, '同じ提案は重ねない'); assert.match(db.getBotMessages(id).at(-1).text, /確認をお願い/);
  rules.act({ id: r.id, action: 'save', text: ' 一文は\n60文字まで ' });
  assert.throws(() => rules.act({ id: r.id, action: 'save' }), /完了|すでに/); assert.throws(() => rules.act({ id: r.id, action: 'cancel' }), /完了/);
  assert.match(await talk(id, 'つづき'), /<覚えたこと>\n- 一文は 60文字まで\n/);
  assert.doesNotMatch(await talk(other, 'やあ'), /60文字/);
  rules.act({ id: r.id, action: 'edit', text: '結論から書く' }); assert.match(await talk(id, 'つづき'), /- 結論から書く/);
  rules.act({ id: r.id, action: 'remove' }); assert.doesNotMatch(await talk(id, 'つづき'), /<覚えたこと>/); assert.equal(db.listRules().length, 0);
  assert.throws(() => rules.act({ id: r.id, action: 'edit', text: 'x' })); assert.throws(() => rules.act({ id: 999, action: 'save' }));
});
test('プロジェクトのBotとタスクは、プロジェクト全体に効く', async () => {
  const p = db.addProject('C:\\proj'), a = make(p), b = make(p), out = make();
  db.updateProject(p, { name: 'P', notes: '手書きの指示' });
  await talk(a, '今後は敬語で', 'はい\n【覚える】敬語で書く'); rules.act({ id: waiting(a)[0].id, action: 'save' });
  assert.match(await talk(b, 'やあ'), /手書きの指示\n- 敬語で書く/); assert.doesNotMatch(await talk(out, 'やあ'), /敬語で書く/);
  const t = db.createTask({ title: 't', project: 'C:\\proj', maker: 'claude' });
  assert.equal(db.getTask(t).notes, '手書きの指示\n- 敬語で書く'); assert.equal(db.getProject(p).notes, '手書きの指示', '指示の欄には混ぜない');
  db.proposeRule('t' + t, 1, '表を使う'); const r = db.roomRules('t' + t)[0];
  db.removeProject(p); assert.throws(() => rules.act({ id: r.id, action: 'save' }), /削除されています/);
  db.addProject('C:\\proj'); rules.act({ id: r.id, action: 'save' }); assert.match(db.getTask(t).notes, /- 表を使う$/);
});
test('スケジュールの返事と、連絡先やパスワードらしいものは提案にしない', async () => {
  const id = make();
  assert.doesNotMatch(await talk(id, '今日の報告', '報告です\n【覚える】毎回送る', 'job'), /【覚える】/);
  assert.equal(db.getBotMessages(id).at(-1).text, '報告です'); assert.equal(waiting(id).length, 0);
  await talk(id, 'x', `a\n【覚える】宛先は a@example.com\n【覚える】鍵は ${'ab12'.repeat(8)}`); assert.equal(waiting(id).length, 0);
  await talk(id, 'x', `a\n【覚える】${'あ'.repeat(201)}`); assert.equal(waiting(id).length, 0);
});
test('30個まで。同じ内容は重ねない', () => {
  const id = make(), room = 'b' + id, add = (t) => { db.proposeRule(room, 1, t); return db.roomRules(room).at(-1).id; };
  for (let i = 0; i < 29; i++) rules.act({ id: add('決まり' + i), action: 'save' });
  assert.throws(() => rules.act({ id: add('決まり1。'), action: 'save' }), /すでに覚えています/);
  rules.act({ id: add('最後'), action: 'save' }); assert.throws(() => rules.act({ id: add('多すぎ'), action: 'save' }), /30個まで/);
});
