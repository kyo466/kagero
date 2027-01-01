// パスワードを、このPCのこのWindowsユーザーでしか戻せない形にする（WindowsのDPAPI）。文字は標準入力で渡し、コマンドには載せない
import { run } from './proc.js';

async function dpapi(way, input) {
  if (process.platform !== 'win32') throw new Error('外部ツールは、現在Windowsでのみ使えます');
  const once = () => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${way}($b, $null, 'CurrentUser')))`], { input, timeoutMs: 30_000 });
  let r = await once();
  if (r.code !== 0 || !r.out) r = await once(); // PCが混んでいると、まれに失敗する。変換だけなので、やり直しても害はない
  if (r.code !== 0 || !r.out) throw new Error(way === 'Protect' ? 'パスワードを保存できませんでした' : '保存したパスワードを読み込めませんでした。外部ツールを切断して、もう一度追加してください');
  return r.out;
}
export const lock = (text) => dpapi('Protect', Buffer.from(text).toString('base64'));
export const unlock = async (locked) => Buffer.from(await dpapi('Unprotect', locked), 'base64').toString('utf8');
