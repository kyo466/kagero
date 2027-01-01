// 図案（SVG）や絵（PNG）を、JPEGにする
import { rm } from 'node:fs/promises'; // rmSyncは、日本語を含む場所でNode 24が落ちるため使わない
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from './proc.js';

const ROOT = import.meta.dirname, EXE = process.versions.electron ? process.execPath : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const fail = (m) => { throw new Error(m); };
// 返事の中から図案だけを取り出す
export function svgIn(text) {
  let s = String(text).match(/<svg[\s>][\s\S]*<\/svg>/i)?.[0] || fail('図案を読み取れませんでした');
  if (s.length > 300_000) fail('図案が大きすぎます');
  if (!/^<svg[^>]*\sxmlns=/i.test(s)) s = s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return s;
}
// image = SVGの文字か、PNGのデータ
export async function draw(image, onChild, [w, h] = [1200, 630]) {
  if (!existsSync(EXE)) fail('画像を作る部品（Electron）が見つかりません');
  const dir = mkdtempSync(path.join(tmpdir(), 'kagero-draw-'));
  try {
    writeFileSync(path.join(dir, Buffer.isBuffer(image) ? 'in.png' : 'in.svg'), image);
    const r = await run(EXE, [path.join(ROOT, 'draw.js'), dir, String(w), String(h)], { timeoutMs: 40_000, onChild }), out = path.join(dir, 'out.jpg');
    if (r.code !== 0 || !existsSync(out)) fail(r.code === 5 ? '図案が壊れていて、描けませんでした' : `画像を作れませんでした（${r.code}）`);
    return readFileSync(out);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}
