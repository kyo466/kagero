import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = path.join(mkdtempSync(path.join(tmpdir(), 'release-test-')), 'data');
const release = await import('./release.js'), db = await import('./db.js');
const real = globalThis.fetch, asked = []; let answer = () => '{"version":"0.2.0"}';
globalThis.fetch = async (url, o) => { asked.push([url, o]); const a = answer(); if (a instanceof Response) return a; return new Response(a); };
after(() => { globalThis.fetch = real; });
const H = 60 * 60_000; let clock = Date.UTC(2027, 0, 1);
const make = (o = {}) => { let n = 0; const r = release.start({ version: '0.1.0', zip: true, now: () => clock, changed: () => n++, ...o }); after(r.stop); return Object.assign(r, { told: () => n }); };
const clear = () => { for (const k of ['release_version', 'release_at', 'release_off']) db.setSetting(k, ''); asked.length = 0; answer = () => '{"version":"0.2.0"}'; };

test('番号の新しさは、文字ではなく数で比べる。番号でないものは、新しいとみなさない', () => {
  for (const [a, b, w] of [['0.2.0', '0.1.9', true], ['0.10.0', '0.9.0', true], ['1.0.0', '0.99.99', true], ['0.1.0', '0.1.0', false], ['0.1.0', '0.2.0', false], ['', '0.1.0', false], ['v9', '0.1.0', false], ['9.9', '0.1.0', false]]) assert.equal(release.newer(a, b), w, `${a} ${b}`);
});
test('1日1回だけ見て、最新版なら1度知らせる。何も送らない', async () => {
  clear(); const r = make(); await r.look();
  assert.deepEqual([asked.length, r.latest(), r.told()], [1, '0.2.0', 1]);
  const [url, o] = asked[0]; assert.equal(url, 'https://kageroai.com/version.json'); assert.deepEqual([o.method, o.body, o.headers, o.redirect], [undefined, undefined, undefined, 'error']);
  clock += 23 * H; await r.look(); assert.equal(asked.length, 1);
  await make().look(); assert.equal(asked.length, 1, '起動し直しても、1日1回');
  clock += 2 * H; await r.look(); assert.deepEqual([asked.length, r.told()], [2, 1], '同じ番号では、もう知らせない');
  assert.equal(make({ version: '0.2.0' }).latest(), '', '入れ替えたら消える');
});
test('つながらない、おかしな返事のときは、黙って後でもう一度見る', async () => {
  for (const bad of [() => { throw new Error('切断'); }, () => 'こわれた', () => '{"version":"<b>9</b>"}', () => '{"version":9}', () => 'null', () => `{"version":"9.0.0","x":"${'a'.repeat(3000)}"}`, () => new Response('ない', { status: 404 })]) {
    clear(); clock += 48 * H; answer = bad; const r = make(); await r.look(); assert.deepEqual([r.latest(), r.told()], ['', 0], String(bad));
    await r.look(); assert.equal(asked.length, 1); await assert.rejects(r.now(), /確認できませんでした/);
    answer = () => '{"version":"0.3.0"}'; clock += 2 * H; await r.look(); assert.equal(r.latest(), '0.3.0');
  }
});
test('オフにしたら見ない。ZIPで入れたものだけが見る', async () => {
  clear(); const r = make(); await r.look(); r.set(false); assert.deepEqual([r.latest(), r.state().on], ['', false]);
  clock += 48 * H; await r.look(); assert.equal(asked.length, 1); await assert.rejects(r.now(), /オンにして/);
  r.set(true); assert.equal(r.latest(), '0.2.0'); assert.deepEqual(await r.now(), { version: '0.1.0', latest: '0.2.0' });
  clear(); const dev = make({ zip: false }); await dev.look(); assert.equal(asked.length, 0); assert.throws(() => dev.set(true), /ZIPで入れた/); await assert.rejects(dev.now());
});
test('開くページは画面の中で決まっていて、サイトからは受け取らない', () => {
  assert.ok(readFileSync('public/app.js', 'utf8').includes(`'${release.PAGE}'`)); assert.ok(!readFileSync('release.js', 'utf8').includes('.url'));
});
