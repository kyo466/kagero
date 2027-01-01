// 偽のComfyUIで、接続、描画、取り消しを確かめる
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const T = mkdtempSync(path.join(tmpdir(), 'comfy-test-')), DIR = path.join(T, '絵 & 1');
process.env.ROOM_DATA = path.join(T, 'data');
let mode = 'ok', seen = [], n = 0;
const s = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const u = new URL(req.url, 'http://x'), send = (v) => res.end(JSON.stringify(v)); seen.push([u.pathname, b && JSON.parse(b)]);
  if (u.pathname === '/system_stats') return send({ system: { comfyui_version: '1' } });
  if (u.pathname === '/prompt') return send(mode === 'refuse' ? { error: { type: 'x' } } : { prompt_id: 'p' + ++n });
  if (u.pathname.startsWith('/history/')) return send(mode === 'wait' ? {} : { ['p' + n]: mode === 'oom' ? { status: { status_str: 'error', messages: ['torch.OutOfMemoryError'] } } : { status: { status_str: 'success' }, outputs: { 7: { images: [{ filename: 'a b.png', subfolder: '', type: 'temp' }] } } } });
  if (u.pathname === '/view') return res.end('PNG:' + u.searchParams.get('filename'));
  send({});
});
await new Promise((r) => s.listen(0, '127.0.0.1', r)); process.env.KAGERO_COMFY_PORT = String(s.address().port);
const comfy = await import('./comfy.js');
after(() => { s.close(); s.closeAllConnections(); });

test('ComfyUIのフォルダだけに接続でき、モデルを選べる。なくなったら使えない', async () => {
  assert.equal(comfy.ready(), false); await assert.rejects(comfy.paint('cat', 'wide'), /接続していません/);
  mkdirSync(path.join(DIR, 'python_embeded'), { recursive: true }); mkdirSync(path.join(DIR, 'ComfyUI', 'models', 'checkpoints', 'sub'), { recursive: true });
  for (const v of ['', 'x', T, DIR]) assert.throws(() => comfy.connect(v));
  writeFileSync(path.join(DIR, 'python_embeded', 'python.exe'), 'x'); writeFileSync(path.join(DIR, 'ComfyUI', 'main.py'), 'x'); assert.throws(() => comfy.connect(DIR), /モデルがありません/);
  for (const f of ['b.safetensors', 'sub/a.ckpt', 'memo.txt']) writeFileSync(path.join(DIR, 'ComfyUI', 'models', 'checkpoints', f), 'x');
  comfy.connect(`"${DIR}"`); const v = comfy.state(); assert.deepEqual([v.on, v.model, v.models.length, v.error], [true, 'b.safetensors', 2, '']); assert.ok(comfy.ready());
  comfy.setModel(path.join('sub', 'a.ckpt')); assert.equal(comfy.state().model, path.join('sub', 'a.ckpt')); assert.throws(() => comfy.setModel('memo.txt')); comfy.setModel('b.safetensors');
});
test('描いた絵を受け取る。性的な絵を避ける言葉を必ず添え、本人の出力先には残さない', async () => {
  seen = []; assert.equal((await comfy.paint(' no humans,\n shop ', 'wide')).toString(), 'PNG:a b.png');
  const w = seen.find((x) => x[0] === '/prompt')[1].prompt; assert.match(w[2].inputs.text, /^no humans, shop, .*safe/); assert.match(w[3].inputs.text, /nsfw/); assert.deepEqual([w[4].inputs.width, w[4].inputs.height], comfy.SIZES.wide);
  assert.ok(!Object.values(w).some((x) => x.class_type === 'SaveImage')); assert.ok(!seen.some((x) => x[0] === '/interrupt')); assert.throws(() => comfy.paint('', 'wide')); assert.throws(() => comfy.paint('a'.repeat(1001), 'wide'));
});
test('失敗は理由を伝える。止めたら自分の分だけを取り消す', async () => {
  mode = 'refuse'; await assert.rejects(comfy.paint('x', 'wide'), /受け付けません/); mode = 'oom'; await assert.rejects(comfy.paint('x', 'wide'), /メモリが足りず/);
  mode = 'wait'; seen = []; let child; const p = comfy.paint('x', 'square', (c) => { child = c; }), next = comfy.paint('y', 'square', () => {}); setTimeout(() => { mode = 'ok'; child.abort(); }, 300);
  await assert.rejects(p, /停止しました/); assert.deepEqual(seen.find((x) => x[0] === '/interrupt')[1], { prompt_id: 'p' + (n - 0) }); assert.ok(await next, '次の人は続けられる');
});
test('ローカルLLMに代わるときだけ、メモリを空ける。空けられなくても続ける', async () => {
  const { gpu } = await import('./gpu.js'); let freed = 0; const other = () => { freed++; throw new Error('x'); };
  seen = []; await comfy.paint('a', 'wide'); await comfy.paint('b', 'wide'); assert.ok(!seen.some((x) => x[0] === '/free'));
  assert.equal(await gpu(() => 1, other), 1); assert.equal(seen.filter((x) => x[0] === '/free').length, 1); await gpu(() => 1, other); assert.equal(freed, 0); await comfy.paint('c', 'wide'); assert.equal(freed, 1);
});
test('起動できないときは、理由を伝えて終わる', async () => {
  await new Promise((r) => { s.close(r); s.closeAllConnections(); }); await assert.rejects(comfy.paint('x', 'wide'), /起動できませんでした/);
  comfy.disconnect(); assert.equal(comfy.state().on, false);
});
