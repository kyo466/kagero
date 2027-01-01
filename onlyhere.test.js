// 「このフォルダの外は読めない」のルールが、外を全部おさえ、中に当たらないことを確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { outside } from './onlyhere.js';

const base = mkdtempSync(path.join(tmpdir(), 'here-test-'));
for (const d of ['task-12', 'task-1', 'task-123', 'task-12.base', 'other', '日本語 の[名前]', 'TASK-2']) mkdirSync(path.join(base, d));
writeFileSync(path.join(base, 'room.db'), 'x');
const here = path.join(base, 'task-12'), rules = outside(here);
// ルールを正規表現にして当てる（* は / をまたがない）
const hit = (p) => rules.some((r) => {
  const full = r.startsWith('..') ? path.posix.normalize(base.replaceAll('\\', '/') + '/' + r.slice(3)).replace(/\/$/, '') : r;
  return new RegExp('^' + full.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*') + '$', 'i').test(p.replaceAll('\\', '/'));
});

test('隣と親は全部だめ。自分の中はよい', () => {
  for (const n of readdirSync(base)) {
    if (n === 'task-12') continue;
    assert.ok(hit(path.join(base, n)), n);
    if (n !== 'room.db') assert.ok(hit(path.join(base, n, 'x', 'y.txt')), n);
  }
  assert.ok(hit(base));
  for (const n of readdirSync(path.dirname(base)).filter((n) => n !== path.basename(base)).slice(0, 300)) assert.ok(hit(path.join(path.dirname(base), n)), n);
  for (const p of ['', 'memo.md', 'other/memo.md', 'task-1/a', '.git']) assert.ok(!hit(path.join(here, p)), p);
});
test('意味がずれる書き方（[ ] と ?）を使わない', () => assert.ok(!rules.some((r) => /[?[\]{}!]/.test(r))));
if (process.platform === 'win32') test('ほかのドライブとネットワークもだめ', () => {
  const own = here[0].toUpperCase();
  assert.equal(rules.filter((r) => /^[A-Z]:\/\*\*$/.test(r)).length, 25);
  assert.ok(!rules.includes(`${own}:/**`) && rules.includes('//**'));
});
