// 許可した端末だけが通ることを確かめる（Tailscaleへの問い合わせは偽物）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'gate-test-'));
const db = await import('./db.js');
const { check } = await import('./gate.js');
let asked = 0;
const ask = async (ip) => { asked++; if (ip === '100.9.9.9') throw new Error('不明'); return { id: ip.startsWith('fd7a') || ip === '100.1.1.1' ? 'phone' : 'muse', name: 'x', os: '' }; };
const via = (o = {}) => ({ host: 'pc.tail.ts.net', 'tailscale-user-login': 'a@b', 'x-forwarded-for': '100.1.1.1', 'x-forwarded-host': 'pc.tail.ts.net', ...o });
const go = (h) => check(h, ask);

test('PC本体は通す。別の名前や別サイトからは通さない', async () => {
  assert.equal(await go({ host: 'localhost:4680' }), 'local');
  assert.equal(await go({ host: '127.0.0.1:4680', origin: 'http://127.0.0.1:4680' }), 'local');
  for (const h of [{}, { host: 'evil.example' }, { host: 'pc.tail.ts.net' }, { host: 'localhost:4680', origin: 'https://evil.example' }, { host: 'localhost:4680', origin: 'null' }]) assert.equal(await go(h), 'no');
});
test('中継された通信は、localhostと名乗ってもPC本体と扱わない', async () => {
  assert.equal(await go(via({ host: 'localhost:4680' })), 'no');
  assert.equal(await go({ host: 'localhost', 'x-forwarded-for': '100.1.1.1' }), 'no');
  assert.equal(await go({ host: 'localhost', 'tailscale-user-login': 'a@b' }), 'no');
});
test('許可した端末だけが通り、取り消すとすぐ通れなくなる', async () => {
  assert.equal(await go(via()), 'pending');
  assert.equal(await go(via({ 'x-forwarded-for': '100.2.2.2' })), 'pending');
  assert.deepEqual(db.listDevices().map((d) => [d.id, d.allowed]).sort(), [['muse', 0], ['phone', 0]]);
  db.allowDevice('phone', true);
  assert.equal(await go(via()), 'ok');
  assert.equal(await go(via({ 'x-forwarded-for': 'fd7a:115c:a1e0::1' })), 'ok'); // 同じ端末のIPv6
  assert.equal(await go(via({ 'x-forwarded-for': '100.2.2.2' })), 'pending');
  const n = asked; await go(via()); assert.equal(asked, n);
  db.allowDevice('phone', false);
  assert.equal(await go(via()), 'pending');
  assert.throws(() => db.allowDevice('none', true));
});
test('一般公開・本人確認なし・調べられない端末は拒否', async () => {
  db.allowDevice('phone', true);
  for (const o of [{ 'tailscale-funnel-request': '?1' }, { 'tailscale-user-login': undefined }, { 'x-forwarded-for': undefined }, { 'x-forwarded-for': '100.1.1.1, 100.2.2.2' }, { 'x-forwarded-for': '100.9.9.9' }, { origin: 'https://evil.example' }]) assert.equal(await go(via(o)), 'no');
});
