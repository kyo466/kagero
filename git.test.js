// タスク先の一覧が、追加した場所からも作られることを確かめる
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'git-test-'));
process.env.ROOM_DATA = path.join(root, 'data');
const { listProjects, status, changes } = await import('./git.js');

test('追加した場所のGitフォルダも一覧に出る。無い場所や壊れた設定でも止まらない', () => {
  mkdirSync(path.join(root, 'more', 'app', '.git'), { recursive: true });
  mkdirSync(path.join(root, 'more', 'plain'));
  const file = path.join(root, 'data', 'folders.json'), names = () => listProjects().map((p) => p.name);
  assert.equal(names()[0], '練習用');
  writeFileSync(file, JSON.stringify([path.join(root, 'none'), path.join(root, 'more')]));
  assert.ok(names().includes('app')); assert.ok(!names().includes('plain'));
  writeFileSync(file, '{');
  assert.equal(names()[0], '練習用');
});

test('ブランチと、変更・追加・削除したファイルが分かる', async () => {
  const dir = path.join(root, 'repo'), g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  mkdirSync(dir); g('init', '-q', '-b', 'main');
  for (const f of ['a.txt', '日本語.txt', 'gone.txt']) writeFileSync(path.join(dir, f), '1\n');
  g('add', '-A'); g('commit', '-qm', '1'); const base = g('rev-parse', 'HEAD').trim();
  assert.deepEqual(await status(dir), { branch: 'main', files: [] });
  assert.deepEqual(await changes(dir), { stat: '', diff: '' });
  writeFileSync(path.join(dir, '日本語.txt'), '2\n'); rmSync(path.join(dir, 'gone.txt')); writeFileSync(path.join(dir, 'new.txt'), 'x');
  assert.deepEqual((await status(dir)).files, [{ mark: 'D', name: 'gone.txt' }, { mark: 'M', name: '日本語.txt' }, { mark: 'A', name: 'new.txt' }]);
  const c = await changes(dir);
  assert.match(c.stat, /変更  日本語.txt/); assert.match(c.diff, /\+2/); assert.match(c.diff, /追加した1ファイル/);
  // 作業場所で先に進んでいても、元のコミットからの変更として数える
  g('add', '-A'); g('commit', '-qm', '2');
  assert.equal((await status(dir)).files.length, 0); assert.equal((await status(dir, base)).files.length, 3);
});
