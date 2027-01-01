// 本人が登録したコマンドを動かす。AIが考えたコマンドは、ここを通らない
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATA } from './db.js';
import { cleanEnv, killTree } from './proc.js';

const KEEP = 200_000; // 出力は末尾だけ残す（バイト）
const utf8 = new TextDecoder('utf-8', { fatal: true }), sjis = new TextDecoder('shift_jis');
// 日本語Windowsの古い道具はShift_JISで書くことがあるので、行ごとに見分ける
export function decode(buf) {
  const lines = [];
  for (let i = 0; i <= buf.length;) {
    let j = buf.indexOf(10, i); if (j < 0) j = buf.length;
    const line = buf.subarray(i, j);
    try { lines.push(utf8.decode(line)); } catch { lines.push(sjis.decode(line)); }
    i = j + 1;
  }
  return lines.join('\n').replace(/\r/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
}

const script = (command) => `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}
$global:LASTEXITCODE = 0
${command}
exit $LASTEXITCODE
`;

// 戻り値: { status: 'ok' | 'fail' | 'timeout', code, output }
export function runCommand({ id, command, cwd, minutes }, onChild) {
  const dir = path.join(DATA, 'run'), file = path.join(dir, `job-${id}.ps1`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, '\ufeff' + script(command)); // PowerShell 5.1 が日本語を読めるようにBOMを付ける
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { cwd, env: { ...cleanEnv(), PYTHONUTF8: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    onChild(child);
    let out = Buffer.alloc(0), timedOut = false, cut = false;
    const add = (d) => { out = Buffer.concat([out, d]); if (out.length > KEEP) { out = out.subarray(out.length - KEEP); cut = true; } };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, minutes * 60_000);
    const done = (status, code, extra = '') => { clearTimeout(timer); resolve({ status, code, output: (cut ? '…（長いため、前は省略）\n' : '') + decode(out) + extra }); };
    child.on('error', (e) => done('fail', null, '起動できませんでした: ' + e.message));
    child.on('close', (code) => done(timedOut ? 'timeout' : code === 0 ? 'ok' : 'fail', code));
  });
}
