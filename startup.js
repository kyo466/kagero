// Windowsにサインインしたときに、Kageroを自動で起動する（スタートアップフォルダのショートカット1つ）
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { getSetting, ROOT, setSetting } from './db.js';
import { run } from './proc.js';

const DIR = process.env.KAGERO_STARTUP || (process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : '');
const LINK = path.join(DIR, 'Kagero.lnk');
// 場所は環境変数で渡す（文字列に埋め込まない）。7 = 最小化
const SCRIPT = `$ErrorActionPreference = 'Stop'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:K_LINK)
$s.TargetPath = $env:K_NODE; $s.Arguments = $env:K_ARGS
$s.WorkingDirectory = $env:K_ROOT; $s.WindowStyle = 7; $s.Description = 'Kagero'; $s.IconLocation = $env:K_ICON; $s.Save()`;
const APP = !!process.env.KAGERO_APP; // デスクトップアプリの中か
delete process.env.KAGERO_APP; // ターミナルなどには引き継がない
const ARGS = APP ? `"${ROOT}" --hidden` : '--disable-warning=ExperimentalWarning server.js';

// Claudeのアプリから起動したKageroでは、登録がWindowsに届かないことがある
const borrowed = () => !process.env.KAGERO_STARTUP && !!process.env.CLAUDECODE;
export function state() {
  const why = process.platform !== 'win32' || !DIR ? '自動起動は、Windowsでのみ使えます'
    : borrowed() ? '今のKageroは、Claudeのアプリから起動されています。Kageroを終了し、フォルダの中の「start.bat」から起動し直すと設定できます' : '';
  return { on: !why && existsSync(LINK), why };
}
export async function set(on) {
  const { why } = state();
  if (why) throw new Error(why);
  if (!on) { if (existsSync(LINK)) unlinkSync(LINK); return; }
  const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { env: { K_LINK: LINK, K_NODE: process.execPath, K_ROOT: ROOT, K_ARGS: ARGS, K_ICON: path.join(ROOT, 'icon.ico') + ',0' }, timeoutMs: 30_000 });
  if (r.code !== 0 || !existsSync(LINK)) throw new Error('自動起動を設定できませんでした');
  setSetting('startup_app', APP ? '1' : '');
}
// start.bat のときに自動起動をオンにしていたら、アプリが起動するように置き換える
export async function follow() {
  if (APP && state().on && !getSetting('startup_app')) await set(true);
}
