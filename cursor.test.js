import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cursorApp } from './cursor.js';

test('Cursorが入っているときだけ見つかる', { skip: process.platform !== 'win32' }, () => {
  const base = mkdtempSync(path.join(tmpdir(), 'cursor-test-')), app = path.join(base, 'Programs', 'cursor');
  assert.equal(cursorApp({ LOCALAPPDATA: base }), null);
  assert.equal(cursorApp({}), null);
  mkdirSync(path.join(app, 'resources', 'app', 'out'), { recursive: true });
  writeFileSync(path.join(app, 'Cursor.exe'), '');
  assert.equal(cursorApp({ LOCALAPPDATA: base }), null); // 消し残しだけのとき
  writeFileSync(path.join(app, 'resources', 'app', 'out', 'cli.js'), '');
  assert.equal(cursorApp({ LOCALAPPDATA: base }), app);
});
