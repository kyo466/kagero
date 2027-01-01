import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cp } from 'node:fs/promises'; // cpSyncは、日本語を含む場所でNode 24が落ちるため使わない
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { trial, watch } from './update.js';

process.env.TEMP = process.env.TMP = mkdtempSync(path.join(tmpdir(), 'update-all-')); // 同時に動くほかのテストと混ざらないように
const ROOT = import.meta.dirname, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), offs = [];
after(() => offs.forEach((f) => f()));
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await wait(10); } assert.fail('起きるはずのことが起きない'); };
function app(o = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'update-test-')); mkdirSync(path.join(root, 'public', 'icons'), { recursive: true });
  const put = (f, t) => writeFileSync(path.join(root, f), t);
  put('server.js', 'a'); put('desktop.js', 'd'); put('x.test.js', 't'); put('public/app.js', 'p'); put('public/icons/a.svg', 's');
  const seen = { restarts: [], tests: 0, busy: false, bad: '' };
  const w = watch({ root, calm: 40, every: 10, log() {}, busy: () => seen.busy, test: async () => { seen.tests++; await wait(20); if (seen.bad) throw new Error(seen.bad); }, restart: (shell) => seen.restarts.push(shell), ...o });
  offs.push(w.stop); return { w, put, seen, root };
}
test('プログラムが変わったら知らせ、押すまでは何もしない。テストと改行だけの違いは知らせない', async () => {
  const { w, put, seen } = app();
  assert.equal(w.state().ready, ''); assert.throws(() => w.start(), /すでに最新版です/);
  put('x.test.js', '変えた'); await wait(120); assert.equal(w.state().ready, '');
  const page = w.state().page; put('public/icons/a.svg', '変えた'); await until(() => w.state().page !== page); assert.equal(w.state().ready, '');
  put('server.js', 'b\r\n'); await until(() => w.state().ready === 'restart'); await wait(60); assert.deepEqual([seen.tests, seen.restarts.length], [0, 0]);
  w.start(); await until(() => seen.restarts.length); assert.deepEqual([seen.tests, seen.restarts], [1, [false]]);
});
test('作業が終わるまで待ち、キャンセルもできる', async () => {
  const { w, put, seen } = app(); seen.busy = true;
  put('desktop.js', 'ee'); await until(() => w.state().ready); w.start(); assert.equal(w.state().phase, 'checking');
  await until(() => w.state().phase === 'waiting'); await wait(60); assert.equal(seen.restarts.length, 0);
  w.cancel(); seen.busy = false; await wait(60); assert.deepEqual([seen.restarts.length, w.state().phase, w.state().ready], [0, '', 'restart']);
  w.start(); await until(() => seen.restarts.length); assert.deepEqual(seen.restarts, [true]);
});
test('確認中に取り消したら、始めない。待つ間にまた変わったら、確認し直す', async () => {
  const { w, put, seen } = app();
  put('server.js', 'bb'); await until(() => w.state().ready); w.start(); w.cancel(); await wait(80); assert.equal(seen.restarts.length, 0);
  seen.busy = true; w.start(); await until(() => w.state().phase === 'waiting'); const n = seen.tests;
  put('server.js', 'ccc'); await until(() => seen.tests === n + 1); seen.busy = false; await until(() => seen.restarts.length);
});
test('動かない版には切り替えず、直ったらまた知らせる', async () => {
  const { w, put, seen } = app(); seen.bad = 'こわれている';
  put('server.js', 'bb'); await until(() => w.state().ready); w.start(); await until(() => w.state().error);
  assert.match(w.state().error, /今のバージョンのまま/); assert.deepEqual([seen.restarts.length, w.state().phase], [0, '']);
  seen.bad = ''; put('server.js', 'ccc'); await until(() => !w.state().error); w.start(); await until(() => seen.restarts.length);
});
test('起動し直せない開き方なら、開き直すよう案内する', async () => {
  const { w, put } = app({ restart: undefined });
  put('server.js', 'bb'); await until(() => w.state().ready === 'manual'); assert.throws(() => w.start(), /開き直してください/);
});
test('試し起動は、動く版だけを通し、後に何も残さない', async () => {
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith('kagero-trial-')).length, n = left();
  await trial(ROOT);
  const dir = mkdtempSync(path.join(tmpdir(), 'update-bad-'));
  for (const f of readdirSync(ROOT)) if (/\.js(on)?$/.test(f) && !/\.test\.js$/.test(f)) await cp(path.join(ROOT, f), path.join(dir, f));
  await cp(path.join(ROOT, 'public'), path.join(dir, 'public'), { recursive: true });
  writeFileSync(path.join(dir, 'notify.js'), 'export const nothing = 1;');
  await assert.rejects(trial(dir), /SyntaxError|does not provide/);
  assert.equal(left(), n);
});
