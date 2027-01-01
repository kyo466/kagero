// 右の列のターミナル。PCの画面からだけ使える（server.js で確かめる）。AIはここを通らない
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { cleanEnv, killTree } from './proc.js';
import { touch } from './db.js';

const KEEP = 200_000, MAX = 8; // 残す文字数 / 同時に開ける数
const fail = (m) => { throw new Error(m); };
const terms = new Map(); let lastId = 0;

// コマンドが終わるたびに、結果と今のフォルダを目印で知らせる
const INIT = `[Console]::OutputEncoding = [Console]::InputEncoding = New-Object Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding; $ProgressPreference = 'SilentlyContinue'
function prompt { $ok = $?; if ($null -ne $KGok) { $ok = $KGok }; [Console]::Out.Write([char]1 + 'KG' + $ok + '|' + $LASTEXITCODE + '|' + (Get-Location).Path + [char]2); ' ' }`;
const MARK = Buffer.from('\x01KG');
const FULLSCREEN = /^\s*(?:(?:vim?|nvim|nano|less|more|top|htop)(?:\.exe)?\b|(?:claude|codex|agy|python3?|py|node)(?:\.exe)?\s*$)/i;

const watchers = new Set();
export const onOutput = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
function tell(t) { // 細かい出力は、まとめて知らせる
  t.timer ??= setTimeout(() => { t.timer = null; for (const fn of watchers) fn(t.id); }, 100);
}
function add(t, s) {
  t.text += s;
  const over = t.text.length - KEEP;
  if (over > 0) { t.text = t.text.slice(over); t.from += over; }
  tell(t);
}
// 進み具合の行は同じ行を書き直すので、最後に書いた分だけを見せる
const utf8 = new TextDecoder('utf-8', { fatal: true }), sjis = new TextDecoder('shift_jis');
function show(buf) {
  let s;
  try { s = utf8.decode(buf); } catch { s = sjis.decode(buf); } // 古い道具はShift_JISで書くことがある
  s = s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r+$/, '');
  return s.slice(s.lastIndexOf('\r') + 1);
}

function launch(t) {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', INIT],
    { cwd: t.cwd, env: { ...cleanEnv(), PYTHONUTF8: '1' }, windowsHide: true });
  Object.assign(t, { child, out: Buffer.alloc(0), err: Buffer.alloc(0), echo: false, space: false, ready: false, wait: '' });
  const alive = () => t.child === child;
  child.stdout.on('data', (d) => { if (alive()) { t.out = Buffer.concat([t.out, d]); readOut(t); tell(t); } });
  child.stderr.on('data', (d) => {
    if (!alive()) return;
    t.err = Buffer.concat([t.err, d]);
    for (let i; (i = t.err.indexOf(10)) >= 0; t.err = t.err.subarray(i + 1)) {
      const line = show(t.err.subarray(0, i)).trimEnd();
      if (!line.includes('[scriptblock]::Create([Text.')) add(t, line + '\n');
    }
    tell(t);
  });
  child.stdin.on('error', () => {});
  child.on('error', (e) => { if (alive()) { add(t, 'PowerShellを起動できませんでした: ' + e.message + '\n'); ended(t); } });
  child.on('close', () => { if (alive()) { flush(t); add(t, '（ターミナルが終了しました。次のコマンドで開き直します）\n'); ended(t); } });
}
function ended(t) { t.child = null; t.busy = false; touch(); }
function flush(t) {
  for (const k of ['out', 'err']) if (t[k].length) { const s = show(t[k]); t[k] = Buffer.alloc(0); if (s.trim()) add(t, s + '\n'); }
}
function readOut(t) {
  for (;;) {
    if (t.space && t.out.length) { if (t.out[0] === 32) t.out = t.out.subarray(1); t.space = false; }
    const nl = t.out.indexOf(10), mk = t.out.indexOf(MARK);
    if (t.echo) { // 送ったコマンドがそのまま返ってくる1行は、見せない
      if (nl < 0) return;
      t.out = t.out.subarray(nl + 1); t.echo = false;
    } else if (mk >= 0 && (nl < 0 || mk < nl)) {
      const end = t.out.indexOf(2, mk);
      if (end < 0) return;
      const [ok, code, ...dir] = t.out.subarray(mk + 3, end).toString().split('|'), rest = t.out.subarray(end + 1);
      t.out = t.out.subarray(0, mk);
      const child = t.child, first = !t.ready;
      t.cwd = dir.join('|'); t.ready = true;
      if (first) { t.out = rest; t.space = true; if (t.wait) write(t, t.wait); continue; }
      const s = show(t.out); if (s.trim()) add(t, s + '\n');
      t.out = rest; t.space = true;
      // エラーの文は別の道で届くので、少しだけ待ってから終わりにする
      setTimeout(() => {
        if (t.child !== child || !t.busy) return;
        t.busy = false; t.ok = ok === 'True' && !Number(code); t.done_at = Date.now();
        if (Number(code)) add(t, `（終了コード ${code}）\n`);
        tell(t); touch();
      }, 40);
    } else if (nl >= 0) { add(t, show(t.out.subarray(0, nl)).trimEnd() + '\n'); t.out = t.out.subarray(nl + 1); } else return;
  }
}
function write(t, command) {
  t.wait = ''; t.echo = true;
  t.child.stdin.write(`$global:LASTEXITCODE = 0; $global:KGok = $null; . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(command + '\n$global:KGok = $?').toString('base64')}'))))\n`);
}

export function open(place, cwd) {
  if (!existsSync(cwd)) fail('フォルダが見つかりません');
  if (terms.size >= MAX) fail(`ターミナルは${MAX}個までです。使わないものを閉じてください`);
  const t = { id: ++lastId, place, cwd, start: cwd, text: '', from: 0, at: 0, busy: false, ok: true, cmd: '', history: [], child: null, timer: null };
  terms.set(t.id, t);
  touch();
  return t.id;
}
const find = (id) => terms.get(id) || fail('ターミナルが見つかりません');
// 動いている間に打った行は、そのコマンドへの返事として渡す
export function input(id, line) {
  const t = find(id), command = String(line ?? '').replace(/\r\n?/g, '\n');
  if (command.length > 20_000) fail('コマンドが長すぎます');
  if (t.busy) {
    if (!t.ready || t.wait) fail('準備しています。少し待ってください');
    add(t, `› ${command}\n`);
    return void t.child.stdin.write(command + '\n');
  }
  if (!command.trim()) fail('コマンドを入力してください');
  if (FULLSCREEN.test(command)) fail('画面全体を使うコマンドや、対話の画面を開くコマンドは、まだ使えません');
  Object.assign(t, { busy: true, cmd: command.trim(), started_at: Date.now() });
  t.history = [...t.history.filter((h) => h !== t.cmd), t.cmd].slice(-50);
  t.at = t.from + t.text.length;
  add(t, `PS ${path.basename(t.cwd) || t.cwd}> ${t.cmd}\n`);
  if (!t.child) {
    if (!existsSync(t.cwd)) t.cwd = t.start;
    launch(t); t.wait = command;
  } else if (t.ready) write(t, command);
  touch();
}
// 止めるときはPowerShellごと止める。次のコマンドは、同じフォルダで新しく開いて動かす
export function stop(id) {
  const t = find(id);
  if (!t.busy) fail('現在は実行されていません');
  const child = t.child;
  flush(t); t.ok = false;
  add(t, '（停止しました）\n');
  ended(t); killTree(child);
}
export function close(id) {
  const t = find(id), child = t.child;
  t.child = null; clearTimeout(t.timer); terms.delete(id); killTree(child);
  touch();
}
export const list = () => [...terms.values()].map(({ id, place, cwd, cmd, busy, ok, started_at, history }) => ({ id, place, cwd, cmd, busy, ok, started_at, history }));
export function read(id, from = 0) {
  const t = find(id), start = Math.max(from, t.from);
  return { from: start, end: t.from + t.text.length, at: t.at, text: t.text.slice(start - t.from),
    tail: t.echo || t.out?.includes(1) ? '' : show(t.out ?? Buffer.alloc(0)) + show(t.err ?? Buffer.alloc(0)) };
}
// Kageroを閉じるときは、動かしたものを残さない
export function closeAll() {
  for (const t of terms.values()) if (t.child?.pid) spawnSync('taskkill', ['/PID', String(t.child.pid), '/T', '/F'], { windowsHide: true });
  terms.clear();
}
