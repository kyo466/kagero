// Web検索の渡し方（本物は呼ばず、渡したコマンドを見る）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'web-test-'));
const realProc = await import('./proc.js'), cmds = [];
mock.module('./proc.js', { namedExports: { ...realProc, run: async (cmd, args) => { cmds.push([cmd, ...args]); return { code: 0, err: '', out: cmd === 'codex'
  ? '{"type":"item.completed","item":{"type":"agent_message","text":"はい"}}' : '{"type":"result","result":"はい","session_id":"s"}' }; } } });
const agents = await import('./agents.js'), report = { child() {}, usage() {}, limits() {} };
const opt = (c, name) => c[c.indexOf(name) + 1];

test('Web検索は、頼んだときだけ渡す。Codexは使わないときも必ず止める', async () => {
  const talk = [{ who: 'user', text: 'x' }], { claude, codex } = agents.MEMBERS, last = () => cmds.at(-1);
  await claude.chat('s', talk, report); assert.equal(opt(last(), '--tools'), ''); assert.ok(!last().includes('--allowedTools'));
  await claude.chat('s', talk, { ...report, web: true }); assert.equal(opt(last(), '--tools'), 'WebSearch'); assert.equal(opt(last(), '--allowedTools'), 'WebSearch');
  await claude.chat('s', talk, { ...report, web: true, gate: { url: 'http://127.0.0.1:1/', token: 't', names: ['a'] } });
  assert.equal(opt(last(), '--allowedTools'), 'WebSearch,mcp__kagero__a'); assert.equal(last().filter((a) => a === '--allowedTools').length, 1);
  await codex.chat('s', talk, report); assert.ok(last().includes('web_search="disabled"'));
  await codex.chat('s', talk, { ...report, web: true }); assert.ok(last().includes('web_search="indexed"')); assert.equal(opt(last(), '--sandbox'), 'read-only');
  await codex.check({ worktree: '.' }, '', 'd', report).catch(() => {}); assert.ok(last().includes('web_search="disabled"'), 'レビューでも検索しない');
  agents.register({ id: 'm9', name: '小', base: 'claude', model: 'haiku' }); assert.equal(agents.MEMBERS.m9.web, true);
  await agents.MEMBERS.m9.chat('s', talk, { ...report, web: true }); assert.equal(opt(last(), '--tools'), 'WebSearch'); assert.equal(opt(last(), '--model'), 'haiku');
});
