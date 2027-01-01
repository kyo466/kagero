// 動いている間にプログラムが新しくなったら知らせ、本人が押したら、作業が終わるのを待って起動し直す
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const fail = (m) => { throw new Error(m); };
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const FAILED = '最新版を起動できなかったため、今のバージョンのまま続けます';

// code = 起動し直すと変わるもの / page = 画面 / shell = デスクトップアプリの外側
function files(root) {
  const code = readdirSync(root).filter((f) => (/\.js$/.test(f) && !/\.test\.js$/.test(f)) || f === 'review-schema.json');
  const page = readdirSync(path.join(root, 'public'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name)));
  return { code: code.sort(), page: page.sort(), shell: code.includes('desktop.js') ? ['desktop.js'] : [] };
}
const stamp = (root) => { const f = files(root); return [...f.code, ...f.page].map((n) => { const s = statSync(path.join(root, n)); return `${n}|${s.size}|${s.mtimeMs}`; }).join('\n'); };
// 改行の種類だけの違いは、最新版とみなさない
const sum = (root, list) => { const h = createHash('sha256'); for (const n of list) h.update(n + '\0').update(readFileSync(path.join(root, n), 'latin1').replaceAll('\r\n', '\n')).update('\0'); return h.digest('hex').slice(0, 16); };
const read = (root) => { const f = files(root); return { code: sum(root, f.code), page: sum(root, f.page), shell: sum(root, f.shell) }; };

// 空のデータで最新版を起動し、画面を返せるかを確かめる。本物のデータには触れない
export async function trial(root) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kagero-trial-'));
  const port = await new Promise((ok, no) => { const s = net.createServer().on('error', no).listen(0, '127.0.0.1', () => { const { port: n } = s.address(); s.close(() => ok(n)); }); });
  const env = { ...process.env, PORT: String(port), ROOM_DATA: path.join(dir, 'data'), KAGERO_STARTUP: dir, KAGERO_TRIAL: '1', ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: '1' }) };
  let err = '', over = false;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const gone = new Promise((r) => { child.on('error', (e) => { err += e.message; over = true; r(); }); child.on('close', () => { over = true; r(); }); });
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  const get = async (p) => { const r = await fetch(`http://localhost:${port}${p}`, { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw new Error(`${p} ${r.status}`); return r.text(); };
  try {
    for (const end = Date.now() + 30_000; Date.now() < end && !over;) {
      let page = ''; try { page = await get('/'); } catch { await wait(250); continue; }
      if (!/<title>Kagero<\/title>/.test(page)) throw new Error('画面を開けません');
      for (const p of ['/app.js', '/style.css', '/api/members', '/api/bots', '/api/tasks']) await get(p);
      return;
    }
    throw new Error(err || '時間内に起動しませんでした');
  } finally { child.kill(); await Promise.race([gone, wait(5000)]); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

// busy = 止めてはいけない作業があるか / restart = 起動し直す（なければ、本人に開き直してもらう）
export function watch({ root, busy, restart, changed = () => {}, test = trial, calm = 15_000, every = 2000, log = console.error }) {
  const first = read(root), boot = `${process.pid}-${Date.now()}`;
  let now = first, last = stamp(root), since = 0, tested = '', phase = '', error = '', turn = 0;
  const newer = () => now.code !== first.code;
  const set = (p, e = '') => { if (p === phase && e === error) return; phase = p; error = e; changed(); };
  async function check() {
    const id = ++turn, code = now.code;
    set('checking');
    let bad = '';
    try { await test(root); } catch (e) { bad = e.message; }
    if (id !== turn) return; // 途中で取り消された
    if (bad) { log(`更新の確認: ${bad}`); set('', FAILED); return; }
    tested = code; set('waiting'); look();
  }
  function look() {
    let s; try { s = stamp(root); } catch { return; } // 書き換えの途中
    if (s !== last) { last = s; since = Date.now(); }
    if (since && Date.now() - since >= calm) { // 書き換えが落ち着いてから知らせる
      let v; try { v = read(root); } catch { return; }
      since = 0;
      if (v.code !== now.code || v.page !== now.page) { now = v; error = ''; changed(); }
    }
    if (phase !== 'waiting' || since) return;
    if (!newer()) { set(''); return; }
    if (tested !== now.code) { check(); return; }
    if (!busy()) { set('restarting'); clearInterval(timer); restart(now.shell !== first.shell); }
  }
  const timer = setInterval(look, every); timer.unref();
  return {
    state: () => ({ boot, page: now.page, ready: !newer() ? '' : restart ? 'restart' : 'manual', phase, error, busy: busy() }),
    start() {
      if (!newer()) fail('すでに最新版です');
      if (!restart) fail('この起動方法では自動で更新できません。Kageroを終了し、開き直してください');
      if (!phase) { if (tested === now.code) { set('waiting'); look(); } else check(); }
    },
    cancel() { if (phase === 'restarting') fail('すでに更新を始めています'); turn++; set(''); },
    look, stop: () => clearInterval(timer),
  };
}
