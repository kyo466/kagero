// メンバーの追加と、土台のAIへの割り当てを確かめる（AIは呼ばない。Ollamaは偽物）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'members-test-'));
const sent = [];
globalThis.fetch = async (url, o) => ({ json: async () => {
  if (url.endsWith('/api/tags')) return { models: [{ model: 'tiny:1b', size: 1, capabilities: ['completion'], details: { context_length: 8192 } }, { model: 'mute', size: 2, capabilities: ['completion'] }, { model: 'embed', size: 2, capabilities: ['embedding'] }] };
  if (url.endsWith('/api/ps')) return { models: [{ model: 'tiny:1b' }] };
  sent.push(JSON.parse(o.body)); return { message: { content: sent.at(-1).model === 'mute' ? '' : 'やあ' }, prompt_eval_count: 3, eval_count: 1 };
} });
const db = await import('./db.js');
const { MEMBERS } = await import('./agents.js');
const members = await import('./members.js');
const report = { child() {}, usage() {}, limits() {} };

test('増やしたローカルLLMは、選んだモデルで会話する', async () => {
  await members.add({ name: 'ちび', base: 'gemma', model: 'tiny:1b', check: false });
  const m = members.list().find((x) => x.name === 'ちび');
  assert.ok(m.local && m.chat && !m.check && !m.make);
  assert.equal(await MEMBERS[m.id].chat('役割', [{ who: 'user', text: 'x' }], report), 'やあ');
  assert.equal(sent.at(-1).model, 'tiny:1b');
  assert.equal(sent.at(-1).options.num_ctx, 8192);
});
test('返事をしないモデルは入れない', async () => {
  await assert.rejects(members.add({ name: '無口', base: 'gemma', model: 'mute' }), /会話できませんでした/);
  assert.ok(!members.list().some((m) => m.name === '無口'));
});
test('おかしな登録は断る', async () => {
  for (const o of [{ base: 'gemma', model: '--evil' }, { base: 'gemma', model: 'embed' }, { base: 'codex', model: 'x' }, { base: 'constructor', model: 'x' }, { base: 'claude', model: 'opus', name: 'ちび' }, { base: 'claude', model: 'opus', name: '' }]) {
    await assert.rejects(members.add({ name: '新人', ...o }));
  }
});
test('Botが使っている間は外せない。外しても名前は残る', async () => {
  const { id } = members.list().find((x) => x.name === 'ちび');
  const bot = db.createBot({ name: 'b', role: 'r', ai: id, icon: null });
  assert.throws(() => members.remove(id), /使っています/);
  assert.throws(() => members.remove('claude'));
  db.updateBot(bot, { removed: 1 });
  members.remove(id);
  const m = members.list().find((x) => x.id === id);
  assert.ok(m.removed); assert.equal(m.name, 'ちび');
  assert.equal(db.listMembers()[0].removed, 1);
});
