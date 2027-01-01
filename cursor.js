// 自分で中を見たり直したりするために、入っているCursorでフォルダを開く
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { cleanEnv } from './proc.js';

export function cursorApp(env = process.env) {
  if (process.platform !== 'win32') return null;
  return [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'cursor'), env.ProgramFiles && path.join(env.ProgramFiles, 'cursor')]
    .find((d) => d && existsSync(path.join(d, 'Cursor.exe')) && existsSync(path.join(d, 'resources', 'app', 'out', 'cli.js'))) || null;
}
// 付属の cursor.cmd と同じ起動のしかた。窓は切り離されるので、Kageroを終えても閉じない
export function openInCursor(dir) {
  const app = cursorApp();
  if (!app) throw new Error('Cursorが見つかりません');
  const env = cleanEnv();
  for (const k of Object.keys(env)) if (/^(VSCODE_|ELECTRON_)/i.test(k)) delete env[k];
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(app, 'Cursor.exe'), [path.join(app, 'resources', 'app', 'out', 'cli.js'), dir],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, detached: true, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(resolve, 15_000); // 開くのが遅いだけなら待たない
    child.on('error', () => { clearTimeout(timer); reject(new Error('Cursorを開けませんでした')); });
    child.on('exit', (code) => { clearTimeout(timer); code ? reject(new Error('Cursorを開けませんでした')) : resolve(); });
    child.unref();
  });
}
