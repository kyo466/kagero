// 本人のPCに入っているComfyUIで画像を描く。通信はこのPCの中だけ
// すでに開いていれば、それを使う（閉じない）。なければ、このPCからしか開けない設定で起動し、しばらく使わなければ閉じる
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DATA, getSetting, setSetting, touch } from './db.js';
import { gpu } from './gpu.js';
import { cleanEnv, killTree } from './proc.js';

const fail = (m) => { throw new Error(m); };
const USER = Number(process.env.KAGERO_COMFY_PORT) || 8188, OURS = USER + 11; // 本人が開いたもの / Kageroが起動するもの
const IDLE = 3 * 60_000, START = 3 * 60_000, LIMIT = 6 * 60_000;
export const SIZES = { wide: [1216, 640], landscape: [1216, 832], square: [1024, 1024], portrait: [832, 1216] };
// 性的な絵や、読めない文字が出ないようにする。モデルの学習に使われた言葉なので英語で書く
const GOOD = 'masterpiece, best quality, highly detailed, safe', BAD = 'nsfw, nude, sexual, suggestive, cleavage, text, watermark, signature, logo, username, lowres, worst quality, low quality, jpeg artifacts, blurry, bad anatomy, bad hands, extra fingers, deformed';

// ---- 設定 ----
const parts = (dir) => ({ exe: path.join(dir, 'python_embeded', 'python.exe'), main: path.join(dir, 'ComfyUI', 'main.py'), models: path.join(dir, 'ComfyUI', 'models', 'checkpoints') });
function modelsIn(dir) {
  try { return readdirSync(parts(dir).models, { recursive: true }).filter((f) => /\.(safetensors|ckpt)$/i.test(f)).sort(); } catch { return []; }
}
export function state() {
  const dir = getSetting('comfy_dir');
  if (!dir) return { on: false, dir: '', model: '', models: [], error: '' };
  const models = modelsIn(dir), model = getSetting('comfy_model'), ok = existsSync(parts(dir).main);
  return { on: true, dir, model, models, error: !ok ? 'フォルダが見つかりません。「＋ 追加」からComfyUIを選び、場所を選び直してください' : !models.includes(model) ? 'モデルが見つかりません。選び直してください' : '' };
}
export const ready = () => { const s = state(); return s.on && !s.error; };
export function connect(value) {
  const v = String(value ?? '').trim().replace(/^"(.*)"$/, '$1'), dir = v && path.isAbsolute(v) ? path.resolve(v) : fail('ComfyUIのフォルダを選択してください');
  const p = parts(dir);
  if (!existsSync(p.exe) || !existsSync(p.main)) fail('ComfyUIが見つかりません。「run_nvidia_gpu.bat」があるフォルダを選択してください');
  const models = modelsIn(dir);
  if (!models.length) fail('画像のモデルがありません。ComfyUIの「models\\checkpoints」に入れてください');
  setSetting('comfy_dir', dir);
  if (!models.includes(getSetting('comfy_model'))) setSetting('comfy_model', models[0]);
  touch();
}
export function setModel(name) { if (!state().models.includes(name)) fail('モデルを選択してください'); setSetting('comfy_model', name); touch(); }
export function disconnect() { setSetting('comfy_dir', ''); close(); }

// ---- 起動と終了 ----
let child = null, timer = null;
async function alive(port) {
  try { return !!(await (await fetch(`http://127.0.0.1:${port}/system_stats`, { signal: AbortSignal.timeout(2000) })).json()).system?.comfyui_version; } catch { return false; }
}
export function close() {
  clearTimeout(timer);
  if (child?.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  child = null;
}
process.on('exit', close);
async function open(signal) {
  for (const port of [USER, OURS]) if (await alive(port)) return port;
  const dir = getSetting('comfy_dir'), { exe } = parts(dir);
  close();
  // 本人のComfyUIと取り合わないように、一時フォルダとデータベースを分ける
  const own = path.join(DATA, 'comfy'); mkdirSync(own, { recursive: true });
  const broken = 'ComfyUIを起動できませんでした。「run_nvidia_gpu.bat」で開けるか確認してください'; let c;
  try { c = spawn(exe, ['-s', path.join('ComfyUI', 'main.py'), '--windows-standalone-build', '--disable-auto-launch', '--listen', '127.0.0.1', '--port', String(OURS), '--temp-directory', own, '--database-url', 'sqlite:///' + path.join(own, 'comfy.db').replaceAll('\\', '/')],
    { cwd: dir, env: cleanEnv(), stdio: 'ignore', windowsHide: true }); } catch { fail(broken); }
  child = c; let dead = false;
  c.on('error', () => { dead = true; }); c.on('exit', () => { dead = true; if (child === c) child = null; });
  for (const end = Date.now() + START; Date.now() < end;) {
    if (signal.aborted) { killTree(c); fail('停止しました'); }
    if (dead) fail(broken);
    if (await alive(OURS)) return OURS;
    await new Promise((r) => { setTimeout(r, 1000); });
  }
  close(); fail('ComfyUIの起動に時間がかかりすぎています');
}

// ローカルLLMに譲る。自分が起動したものは閉じ、本人が開いたものはメモリだけ空ける（次に描くときに読み直す）
async function letGo() {
  if (child) return close();
  await fetch(`http://127.0.0.1:${USER}/free`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
}

// ---- 描く ----
const flow = (model, prompt, [width, height], seed) => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: model } },
  2: { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: `${prompt}, ${GOOD}` } },
  3: { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: BAD } },
  4: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
  5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed, steps: 26, cfg: 5, sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 1 } },
  6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  7: { class_type: 'PreviewImage', inputs: { images: ['6', 0] } }, // 一時フォルダに置くだけで、本人の出力先には残さない
});
export function clean(prompt) {
  const p = String(prompt ?? '').replace(/\s+/g, ' ').trim();
  if (!p || p.length > 1000) fail('絵の説明は1〜1000文字にしてください');
  return p;
}
// PNGを返す。onChild で渡すものの abort() で止められる
export function paint(prompt, size, onChild) {
  const text = clean(prompt), box = SIZES[size] || SIZES.landscape, stop = new AbortController();
  onChild?.({ abort: () => stop.abort() });
  return gpu(async () => {
    const s = state(); if (!s.on) fail('ComfyUIに接続していません'); if (s.error) fail(s.error);
    if (stop.signal.aborted) fail('停止しました');
    clearTimeout(timer);
    const port = await open(stop.signal), base = `http://127.0.0.1:${port}`, end = Date.now() + LIMIT;
    const ask = async (p, d) => { const r = await fetch(base + p, { signal: AbortSignal.timeout(30_000), ...(d && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) }) }); return r; };
    let id = '';
    try {
      const made = await (await ask('/prompt', { prompt: flow(s.model, text, box, Math.floor(Math.random() * 2 ** 48)), client_id: 'kagero' })).json();
      id = made.prompt_id || fail('ComfyUIが依頼を受け付けませんでした。モデルを選び直してください');
      for (;;) {
        if (stop.signal.aborted) fail('停止しました');
        if (Date.now() > end) fail('ComfyUIが時間内に終わりませんでした');
        const h = (await (await ask('/history/' + id)).json())[id];
        if (h?.status?.status_str === 'error') { id = ''; fail(/OutOfMemory/i.test(JSON.stringify(h.status)) ? 'グラフィックボードのメモリが足りず、描けませんでした' : 'ComfyUIで描けませんでした。モデルを確認してください'); }
        const image = h?.outputs?.['7']?.images?.[0];
        if (image) { id = ''; return Buffer.from(await (await ask('/view?' + new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type }))).arrayBuffer()); }
        await new Promise((r) => { setTimeout(r, 700); });
      }
    } catch (e) {
      throw /fetch failed|aborted|timeout/i.test(e.message) ? new Error('ComfyUIとの通信が切れました') : e;
    } finally {
      // 途中でやめたときは、自分が頼んだ分だけを取り消す
      if (id) for (const [p, d] of [['/queue', { delete: [id] }], ['/interrupt', { prompt_id: id }]]) await ask(p, d).catch(() => {});
      if (child) { clearTimeout(timer); timer = setTimeout(close, IDLE); timer.unref(); }
    }
  }, letGo);
}
