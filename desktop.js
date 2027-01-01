// デスクトップアプリ（Electron）。Kagero本体(server.js)を裏で動かし、専用のウィンドウで開く
import { app, BrowserWindow, dialog, Menu, nativeTheme, screen, shell, Tray } from 'electron';
import { fork } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = import.meta.dirname, DATA = process.env.ROOM_DATA || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 4680, HOME = `http://localhost:${PORT}`, ID = 'com.kageroai.kagero';
const ICON = path.join(ROOT, 'icon.ico'), HIDDEN = '--hidden';
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

app.setPath('userData', path.join(DATA, 'app')); // 画面の記憶も、Kageroのデータと同じ場所に置く
app.setAppUserModelId(ID);
const stateFile = path.join(DATA, 'app', 'window.json');
let state = {}; try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { /* 初回 */ }
const save = (v) => { state = { ...state, ...v }; try { writeFileSync(stateFile, JSON.stringify(state)); } catch { /* 覚えられないだけ */ } };

// ---- 本体 ----
let child = null, quitting = false, renew = '', falls = [];
async function alive() {
  try { const r = await fetch(HOME, { signal: AbortSignal.timeout(2000) }); return r.ok && /<title>Kagero<\/title>/.test(await r.text()); } catch { return false; }
}
function start() {
  let err = '';
  child = fork(path.join(ROOT, 'server.js'), [], { cwd: ROOT, env: { ...process.env, KAGERO_APP: '1', KAGERO_RESTART: 'app' }, execArgv: ['--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
  child.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
  child.on('message', (m) => { if (m?.restart) renew = m.restart; }); // 更新のために終わる
  child.on('exit', () => {
    child = null;
    if (quitting) return;
    if (renew) { const all = renew === 'app'; renew = ''; if (all) relaunch(); else watch(); return; }
    falls = [...falls.filter((t) => Date.now() - t < 60_000), Date.now()];
    if (falls.length >= 3) { quitting = true; dialog.showErrorBox('Kagero', `Kageroを起動できませんでした。\n\n${err.trim()}`); app.exit(1); }
  });
}
// start.bat で動いているKageroがあれば、それを使う。止まったら、こちらで起動する
async function ensure() {
  for (let i = 0; i < 60 && !quitting; i++) {
    if (await alive()) return true;
    if (!child) start();
    await wait(500);
  }
  return false;
}
// アプリごと新しくする。画面を閉じていたなら、閉じたまま
function relaunch() {
  quitting = true;
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== HIDDEN), ...(win?.isVisible() ? [] : [HIDDEN])] });
  app.quit();
}
let checking = false;
async function watch() {
  if (checking || quitting) return;
  checking = true;
  try { if (!child && !(await alive())) await ensure(); } finally { checking = false; }
}

// ---- ウィンドウ ----
let win = null;
const mine = (url) => { try { return new URL(url).origin === HOME; } catch { return false; } };
const outside = (url) => { if (/^https?:\/\//i.test(url) && !mine(url)) shell.openExternal(url); };
// 外したモニターの位置を覚えていたら、使わない
function bounds() {
  const b = state.bounds;
  if (!b) return {};
  const a = screen.getDisplayMatching(b).workArea;
  return b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y - 10 && b.y < a.y + a.height - 60 ? b : { width: b.width, height: b.height };
}
function show() {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
  win = new BrowserWindow({ width: 1360, height: 880, ...bounds(), minWidth: 420, minHeight: 480, title: 'Kagero', icon: ICON, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f151d' : '#ffffff', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  // タスクバーに固定したときも、Kageroとして起動させる
  win.setAppDetails({ appId: ID, appIconPath: ICON, appIconIndex: 0, relaunchCommand: `"${process.execPath}" "${ROOT}"`, relaunchDisplayName: 'Kagero' });
  if (state.max) win.maximize();
  const w = win.webContents;
  w.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  w.on('will-navigate', (e) => { if (!mine(e.url)) { e.preventDefault(); outside(e.url); } });
  w.on('will-attach-webview', (e) => e.preventDefault());
  w.session.setPermissionRequestHandler((_, name, done) => done(name === 'clipboard-sanitized-write'));
  w.session.setPermissionCheckHandler((_, name) => name === 'clipboard-sanitized-write');
  w.on('did-fail-load', async (_, code, __, ___, main) => { if (main && code !== -3 && await ensure() && win) win.loadURL(HOME); });
  w.on('render-process-gone', () => { if (!quitting && win) win.loadURL(HOME); });
  w.on('context-menu', (_, p) => {
    const items = p.isEditable ? [['切り取り', 'cut', p.editFlags.canCut], ['コピー', 'copy', p.editFlags.canCopy], ['貼り付け', 'paste', p.editFlags.canPaste], ['すべて選択', 'selectAll', true]]
      : p.selectionText.trim() ? [['コピー', 'copy', true]] : [];
    if (items.length) Menu.buildFromTemplate(items.map(([label, role, enabled]) => ({ label, role, enabled }))).popup({ window: win });
  });
  w.on('before-input-event', (e, k) => { if (k.type === 'keyDown' && (k.key === 'F5' || (k.control && !k.shift && k.key.toLowerCase() === 'r'))) { e.preventDefault(); w.reload(); } });
  win.once('ready-to-show', () => win?.show());
  win.on('close', (e) => {
    save({ bounds: win.getNormalBounds(), max: win.isMaximized() });
    if (quitting) return;
    e.preventDefault(); win.hide();
    if (!state.told) { save({ told: true }); tray.displayBalloon({ iconType: 'none', title: 'Kageroは動作を続けています', content: '終了するには、通知領域のアイコンを右クリックして「終了」を選択してください。' }); }
  });
  win.on('closed', () => { win = null; });
  win.loadURL(HOME);
}

// ---- 終了 ----
async function busy() {
  const get = async (p) => (await fetch(`${HOME}/api/${p}`, { signal: AbortSignal.timeout(3000) })).json();
  try {
    const [{ tasks }, bots, jobs, terms] = await Promise.all(['tasks', 'bots', 'jobs', 'terms'].map(get));
    return tasks.some((t) => ['queued', 'working', 'reviewing', 'merging'].includes(t.status)) || bots.some((b) => b.status === 'thinking') || jobs.some((j) => j.running) || terms.some((t) => t.busy);
  } catch { return false; }
}
let asking = false;
async function quit() {
  if (asking || quitting) return;
  asking = true;
  try {
    if (child && await busy()) {
      const { response } = await dialog.showMessageBox({ type: 'warning', title: 'Kagero', message: '実行中の処理があります。終了しますか？', detail: '終了すると、実行中の処理は停止します。', buttons: ['終了', 'キャンセル'], defaultId: 1, cancelId: 1, noLink: true });
      if (response !== 0) return;
    }
    quitting = true;
    if (child) { const c = child, gone = new Promise((r) => { c.once('exit', r); }); try { c.send('quit'); } catch { /* もう終わっている */ } await Promise.race([gone, wait(5000)]); child?.kill(); }
    app.quit();
  } finally { asking = false; }
}

// 配布用の Kagero.exe では、最初の1回（とフォルダを移した後）だけ、デスクトップにアイコンを作るか聞く
const LINK = path.join(process.env.KAGERO_DESKTOP || app.getPath('desktop'), 'Kagero.lnk');
const makeLink = () => shell.writeShortcutLink(LINK, 'create', { target: process.execPath, args: `"${ROOT}"`, cwd: ROOT, icon: ICON, iconIndex: 0, appUserModelId: ID, description: 'Kagero' });
async function offerLink() {
  if (!app.isPackaged || state.linked === process.execPath || !win) return;
  const { response } = await dialog.showMessageBox(win, { type: 'question', title: 'Kagero', message: 'デスクトップに、Kageroのアイコンを作りますか？', detail: 'フォルダを後で移すと、アイコンからは開けなくなります。先に、ずっと置いておける場所に移しておくと安心です。', buttons: ['作る', '作らない'], defaultId: 0, cancelId: 1, noLink: true });
  if (response === 0 && !makeLink()) return dialog.showErrorBox('Kagero', 'アイコンを作れませんでした。');
  save({ linked: process.execPath });
}

// ---- 起動 ----（入り口のファイルを読み終えるまで準備完了にならないので、ここでは await しない）
let tray = null;
if (process.argv.includes('--install')) { // デスクトップにアイコンを置いて終わる
  app.whenReady().then(() => {
    app.exit(makeLink() ? 0 : 1);
  });
} else if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on('second-instance', (_, argv) => { if (!argv.includes(HIDDEN) && tray) show(); });
  app.on('window-all-closed', () => {}); // 画面を閉じても、スケジュールとスマホのために動き続ける
  app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quit(); } });
  app.whenReady().then(boot);
}
async function boot() {
  Menu.setApplicationMenu(null);
  tray = new Tray(ICON);
  tray.setToolTip('Kagero');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Kageroを開く', click: show }, { label: 'ブラウザで開く', click: () => shell.openExternal(HOME) }, { type: 'separator' }, { label: '終了', click: quit }]));
  tray.on('click', show);
  const ok = await ensure();
  if (!quitting && !ok) { dialog.showErrorBox('Kagero', 'Kageroを起動できませんでした。'); quitting = true; app.exit(1); }
  if (!quitting && !process.argv.includes(HIDDEN)) { show(); win.once('show', () => offerLink().catch(() => {})); }
  setInterval(watch, 5000);
}
