// 図案（SVG）か絵（PNG）を、決めた大きさのJPEGにする。Electronの見えない画面で描く小さなプログラム（picture.js から起動する）
// 図案は「画像」として読み込むので、中のプログラムは動かず、外のファイルも読まない。念のため通信もすべて止める
import { app, BrowserWindow, nativeImage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [dir, W, H] = [process.argv.at(-3), Number(process.argv.at(-2)), Number(process.argv.at(-1))];
app.setPath('userData', path.join(dir, 'app'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
setTimeout(() => app.exit(3), 25_000);
// 絵は、画面を通さずに切り抜いて縮める（大きくて、画面には渡せない）
function photo() {
  const img = nativeImage.createFromPath(path.join(dir, 'in.png')), { width: w, height: h } = img.getSize(), k = w && h ? Math.min(w / W, h / H) : 0;
  if (!k) return null;
  const cw = Math.min(w, Math.round(W * k)), ch = Math.min(h, Math.round(H * k));
  return img.crop({ x: (w - cw) >> 1, y: (h - ch) >> 1, width: cw, height: ch }).resize({ width: W, height: H, quality: 'best' });
}
async function sketch() {
  const w = new BrowserWindow({ width: W, height: H, useContentSize: true, show: false, frame: false, webPreferences: { offscreen: true, sandbox: true, javascript: false } });
  w.webContents.session.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith('data:') }));
  const src = readFileSync(path.join(dir, 'in.svg')).toString('base64');
  const page = `<!doctype html><style>*{margin:0}body{background:#fff;overflow:hidden}img{display:block;width:${W}px;height:${H}px;object-fit:cover}</style><img src="data:image/svg+xml;base64,${src}">`;
  let last = null; w.webContents.on('paint', (_, __, image) => { last = image; });
  await w.loadURL('data:text/html;base64,' + Buffer.from(page).toString('base64'));
  for (let i = 0; i < 10; i++) { w.webContents.invalidate(); await new Promise((r) => { setTimeout(r, 100); }); }
  return last;
}
app.whenReady().then(async () => {
  const last = existsSync(path.join(dir, 'in.png')) ? photo() : await sketch();
  const { width, height } = last?.getSize() || {}, px = last?.toBitmap();
  if (width !== W || height !== H) return app.exit(4);
  // ほぼ1色なら、図案が壊れていて描けていない
  const seen = new Map(); let n = 0;
  for (let i = 0; i < px.length; i += 4 * 97) { const c = (px[i] >> 4 << 8) | (px[i + 1] >> 4 << 4) | (px[i + 2] >> 4); seen.set(c, (seen.get(c) || 0) + 1); n++; }
  if (Math.max(...seen.values()) / n > 0.98) return app.exit(5);
  writeFileSync(path.join(dir, 'out.jpg'), last.toJPEG(88));
  app.exit(0);
}).catch(() => app.exit(6));
