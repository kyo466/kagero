// Grok Buildの呼び方を確かめる（本物は呼ばない。コマンドの代わりに記録する）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'grok-test-'));
const real = await import('./proc.js');
const calls = [];
let percent = 10, answer = { result: 'やあ', session_id: 's1', usage: { input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 1 } };
mock.module('./proc.js', { namedExports: { cleanEnv: real.cleanEnv, killTree: real.killTree, run: async (cmd, args, o) => {
  calls.push({ args, ...o });
  const out = args[0] === 'usage' ? { usedPercent: percent, period: 'weekly', resetsAt: '2026-12-26T20:58:38Z' } : answer;
  return { code: 0, out: JSON.stringify(out), err: '' };
} } });
const { MEMBERS } = await import('./agents.js');
const got = {};
const report = { child() {}, usage: (u) => { got.usage = u; }, limits: (l) => { got.limits = l; } };
const say = () => MEMBERS.grok.chat('役割です', [{ who: 'user', text: 'こんにちは' }], report);

test('道具とほかのAIの設定を渡さず、履歴も消す', async () => {
  assert.equal(await say(), 'やあ');
  const c = calls.find((x) => x.args.includes('-p'));
  assert.equal(c.args[c.args.indexOf('--tools') + 1], 'todo_write');
  for (const t of ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'WebFetch', 'MCPTool']) assert.ok(c.args.some((a, i) => a === t && c.args[i - 1] === '--deny'), t);
  assert.equal(c.env.GROK_CLAUDE_HOOKS_ENABLED, 'false');
  assert.match(c.input, /役割です[\s\S]*こんにちは/);
  assert.deepEqual(calls.at(-1).args, ['sessions', 'delete', 's1']);
  assert.deepEqual(got.usage, { fresh: 5, cached: 2, output: 1 });
  assert.equal(got.limits[0].percent, 10);
});
test('作成担当は、作業場所の中だけ書け、外は読めない。レビュー担当にはならない', async () => {
  assert.ok(!MEMBERS.grok.check);
  const dir = path.join(process.env.ROOM_DATA, 'worktrees', 'task-1');
  mkdirSync(dir, { recursive: true }); mkdirSync(path.join(dir, '..', 'other'));
  const r = await MEMBERS.grok.make({ worktree: dir, session: 'old' }, '直して', report);
  assert.deepEqual(r, { text: 'やあ', session: 's1' });
  const c = calls.at(-1), after = (k) => c.args.filter((_, i) => c.args[i - 1] === k);
  assert.equal(c.cwd, dir);
  assert.deepEqual(after('--allow'), ['Edit(./**)']);
  assert.deepEqual(after('--permission-mode'), ['dontAsk']);
  assert.deepEqual(after('--resume'), ['old']);
  for (const t of ['Bash', 'WebFetch', 'MCPTool', 'Read(..)', 'Read(../o*/**)']) assert.ok(after('--deny').includes(t), t);
  assert.ok(!after('--deny').includes('Read'));
});
test('空の返事は失敗にする', async () => {
  const keep = answer; answer = { result: '' };
  await assert.rejects(say(), /止まりました/); answer = keep;
});
test('枠が残り少ないときは、追加料金になる前に止める', async () => {
  percent = 96; await MEMBERS.grok.limits();
  const n = calls.length;
  await assert.rejects(say(), /追加料金/);
  assert.ok(!calls.slice(n).some((c) => c.args.includes('-p')));
  percent = 0; assert.equal(await say(), 'やあ'); // 枠が戻れば、また話せる
});
