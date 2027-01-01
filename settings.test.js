import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const T = mkdtempSync(path.join(tmpdir(), 'settings-test-')), START = path.join(T, 'スタート & 1');
mkdirSync(START); process.env.ROOM_DATA = path.join(T, 'data'); process.env.KAGERO_STARTUP = START;
const db = await import('./db.js'), backup = await import('./backup.js'), startup = await import('./startup.js');

test('バックアップは使用中でも最近の会話まで入り、そこから戻せる', () => {
  const id = db.createBot({ name: '記者', role: 'r', ai: 'claude', icon: null });
  assert.ok(existsSync(path.join(db.DATA, 'room.db-wal')));
  const at = new Date(2026, 0, 2, 3, 4, 5), { name } = backup.create(at);
  assert.equal(name, 'kagero-20260102-030405.db'); assert.throws(() => backup.create(at), /少し待って/);
  const s = backup.state(); assert.equal(s.count, 1); assert.ok(s.last && s.same && !s.missing);
  const back = path.join(T, 'back'); mkdirSync(back); copyFileSync(path.join(s.dir, name), path.join(back, 'room.db'));
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `import('./db.js').then((d) => console.log(d.getBot(${id}).name))`], { cwd: db.ROOT, env: { ...process.env, ROOM_DATA: back } });
  assert.equal(String(out).trim(), '記者');
});
test('保存先は、実在するフォルダだけ。なくなったら知らせる', () => {
  for (const v of ['data', path.join(T, 'ない'), path.join(db.DATA, 'room.db')]) assert.throws(() => backup.setFolder(v), /見つかりません/);
  const d = path.join(T, "控え 'x"); mkdirSync(d); backup.setFolder(`"${d}"`); backup.create();
  assert.deepEqual([backup.state().count, readdirSync(d).length], [1, 1]);
  db.setSetting('backup_dir', path.join(T, 'ない')); assert.ok(backup.state().missing); assert.throws(() => backup.create(), /保存先が見つかりません/);
  backup.setFolder(''); assert.equal(backup.folder(), path.join(db.DATA, 'backups'));
});
test('自動起動は、ショートカットを1つ置いて、消すだけ', { skip: process.platform !== 'win32' }, async () => {
  assert.deepEqual(startup.state(), { on: false, why: '' });
  await startup.set(true); await startup.set(true);
  assert.deepEqual(readdirSync(START), ['Kagero.lnk']); assert.ok(startup.state().on);
  const read = execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:K); $s.TargetPath; $s.Arguments; $s.WorkingDirectory; $s.WindowStyle'], { env: { ...process.env, K: path.join(START, 'Kagero.lnk') } });
  assert.deepEqual(String(read).trim().split(/\r?\n/).map((x) => x.toLowerCase()), [process.execPath, '--disable-warning=ExperimentalWarning server.js', db.ROOT, '7'].map((x) => x.toLowerCase()));
  await startup.set(false); assert.deepEqual(readdirSync(START), []); await startup.set(false);
});
test('どの色でも、文字が読める濃さになっている', () => {
  const css = readFileSync(path.join(db.ROOT, 'public', 'style.css'), 'utf8');
  const lum = (h) => { const x = h.length === 4 ? h.replace(/\w/g, '$&$&') : h; const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(x.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const mains = [...css.matchAll(/--main:light-dark\((#\w+),(#\w+)\)/g)], picks = [...css.matchAll(/--pick:(#\w+)/g)];
  assert.deepEqual([mains.length, picks.length], [5, 5]);
  for (const [, light, dark] of mains) { for (const bg of ['#fff', '#eff5fc']) assert.ok(ratio(light, bg) >= 4.5, light + bg); for (const bg of ['#061522', '#0f151d', '#151d28']) assert.ok(ratio(dark, bg) >= 4.5, dark + bg); }
  for (const [, c] of picks) assert.ok(ratio('#fff', c) >= 4.5, c);
});
test('start.batで入れた自動起動は、アプリで開くとアプリ用に置き換わる', { skip: process.platform !== 'win32' }, async () => {
  await startup.set(true);
  const go = (env) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "import('./startup.js').then((s) => s.follow())"], { cwd: db.ROOT, env: { ...process.env, ...env } });
  const args = () => String(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(New-Object -ComObject WScript.Shell).CreateShortcut($env:K).Arguments'], { env: { ...process.env, K: path.join(START, 'Kagero.lnk') } })).trim();
  go({}); assert.match(args(), /server\.js$/);
  go({ KAGERO_APP: '1' }); assert.equal(args(), `"${db.ROOT}" --hidden`);
  await startup.set(false); go({ KAGERO_APP: '1' }); assert.deepEqual(readdirSync(START), []);
});
test('どのAIにも、画面に出すアイコンがある', async () => {
  const { MEMBERS } = await import('./agents.js');
  for (const id of [...Object.keys(MEMBERS).filter((k) => !MEMBERS[k].custom), 'ollama']) {
    const s = readFileSync(path.join(db.ROOT, 'public', 'icons', id + '.svg'), 'utf8');
    assert.match(s, /^<svg /); assert.doesNotMatch(s, /<script|\son\w+=|href="[^#]/, id);
  }
});
