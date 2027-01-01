// Gitを使わないふつうのフォルダ用の、作業場所と取り込み。
// タスクごとに控え（始めたときの姿）と作業場所の2つのコピーを作り、OKのときに変わったファイルだけを戻す
import { hidden } from './hidden.js';
import { constants, copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DATA } from './db.js';
import { lineDiff } from './linediff.js';

export const MAX_FILES = Number(process.env.ROOM_MAX_FILES) || 5000, MAX_BYTES = 300 * 1024 * 1024;
const fail = (m) => { throw new Error(m); };
export class Overlap extends Error {}

const SKIP_DIR = new Set(['.git', 'node_modules', '$recycle.bin', 'system volume information']);
const SKIP_FILE = /^(~\$.*|desktop\.ini|thumbs\.db|\.ds_store)$/i;
// 鍵やパスワードが入りやすいファイルは、AIに見せない

// フォルダの中のファイル一覧。リンクはたどらない（フォルダの外に出てしまうため）
async function walk(root, limited = false) {
  const files = new Map(), secrets = []; let bytes = 0;
  const visit = async (dir) => {
    for (const d of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const name = dir ? `${dir}/${d.name}` : d.name;
      if (d.isDirectory()) { if (!SKIP_DIR.has(d.name.toLowerCase())) await visit(name); continue; }
      if (!d.isFile() || SKIP_FILE.test(d.name)) continue;
      if (limited && hidden(name)) { secrets.push(name); continue; }
      const s = await lstat(path.join(root, name));
      files.set(name, { size: s.size, time: s.mtimeMs }); bytes += s.size;
      if (limited && (files.size > MAX_FILES || bytes > MAX_BYTES)) {
        fail(`フォルダが大きすぎます（${MAX_FILES.toLocaleString('ja-JP')}ファイル、または${MAX_BYTES / 1024 / 1024}MBまで）。中の小さいフォルダを選んでください`);
      }
    }
  };
  await visit('');
  return { files, secrets };
}
const inside = (child, parent) => { const r = path.relative(parent, child); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };
export async function check(dir) {
  if (!(await stat(dir)).isDirectory()) fail('フォルダを選んでください');
  if (inside(DATA, dir)) fail('Kageroのデータが入っているフォルダは選べません');
  await walk(dir, true).catch((e) => fail(e.code ? `フォルダを読めませんでした: ${e.message}` : e.message));
}

const WORK = path.join(DATA, 'worktrees');
const baseOf = (task) => path.join(WORK, `task-${task.id}.base`);
const undoOf = (id) => path.join(DATA, 'undo', `task-${id}`);
const at = (root, name) => path.join(root, ...name.split('/'));
async function put(from, to) { await mkdir(path.dirname(to), { recursive: true }); await copyFile(from, to, constants.COPYFILE_FICLONE); }

export async function openWorktree(task) {
  const worktree = path.join(WORK, `task-${task.id}`), base = baseOf(task);
  for (const d of [worktree, base]) { await rm(d, { recursive: true, force: true }); await mkdir(d, { recursive: true }); }
  await check(task.project);
  const { files, secrets } = await walk(task.project, true);
  for (const name of files.keys()) {
    await put(at(task.project, name), at(base, name)).catch((e) => fail(`「${name}」を読めませんでした。ほかのアプリで開いていたら、閉じてから「もう一度」を押してください（${e.code}）`));
    await put(at(base, name), at(worktree, name));
  }
  return { base_commit: 'copy', worktree, secrets };
}

async function same(a, b, x, y) { // a, b は場所、x, y は walk で得た大きさと時刻
  if (!x || !y) return !x && !y;
  if (x.size !== y.size) return false;
  return x.time === y.time || (await readFile(a)).equals(await readFile(b));
}
async function changed(task) {
  const base = baseOf(task), [b, w] = await Promise.all([walk(base), walk(task.worktree)]), out = [];
  for (const name of [...new Set([...b.files.keys(), ...w.files.keys()])].sort()) {
    const x = b.files.get(name), y = w.files.get(name);
    if (!(await same(at(base, name), at(task.worktree, name), x, y))) out.push({ mark: x ? (y ? 'M' : 'D') : 'A', name });
  }
  return out;
}
const utf8 = new TextDecoder('utf-8', { fatal: true }), sjis = new TextDecoder('shift_jis');
async function textOf(file) {
  const buf = await readFile(file).catch((e) => (e.code === 'ENOENT' ? null : fail(e.message)));
  if (!buf) return '';
  if (buf.subarray(0, 8000).includes(0)) return null;
  try { return utf8.decode(buf); } catch { return sjis.decode(buf); }
}
async function diffOf(task, files) {
  const out = [];
  for (const { mark, name } of files) {
    const [a, b] = await Promise.all([textOf(at(baseOf(task), name)), textOf(at(task.worktree, name))]);
    out.push(`--- ${mark === 'A' ? '（なし）' : name}\n+++ ${mark === 'D' ? '（削除）' : name}\n${a == null || b == null ? '（文字のファイルではないため、中身は表示できません）' : lineDiff(a, b) || '（中身は空です）'}`);
  }
  return out.join('\n\n');
}
const WORD = { A: '追加', M: '変更', D: '削除' };
export const diff = async (task) => diffOf(task, await changed(task));
export const diffStat = async (task) => (await changed(task)).map((f) => `${WORD[f.mark]}  ${f.name}`).join('\n');
export const status = async (task) => ({ branch: '', files: await changed(task) });
export async function changes(task) { return { stat: await diffStat(task), diff: (await diff(task)).slice(0, 500_000) }; }
export const commitAll = async () => {};

// ---- 元のフォルダを書き換える ----
const hash = async (file) => {
  const buf = await readFile(file).catch((e) => (e.code === 'ENOENT' ? null : fail(e.message)));
  return buf && createHash('sha256').update(buf).digest('hex');
};
// 途中にリンクがあると、フォルダの外を書き換えてしまうので断る
async function guard(root, name) {
  let p = root; const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    p = path.join(p, part);
    const s = await lstat(p).catch((e) => (e.code === 'ENOENT' ? null : fail(e.message)));
    if (!s) return;
    if (s.isSymbolicLink()) fail(`「${name}」はほかの場所へのリンクを通るため、書き換えられません`);
    if (i < parts.length - 1 ? !s.isDirectory() : !s.isFile()) fail(`「${name}」と同じ名前の、別の種類のものが元のフォルダにあります`);
  }
}
// names のファイルを from の姿にする（from に無ければ消す）。今の姿は keep に残し、失敗したら全部戻す
async function replace(root, names, from, keep) {
  for (const n of names) await guard(root, n);
  for (const n of names) if (existsSync(at(root, n))) await put(at(root, n), at(keep, n));
  const move = async (n, src) => { if (existsSync(at(src, n))) await put(at(src, n), at(root, n)); else await rm(at(root, n), { force: true }); };
  const done = [];
  try { for (const n of names) { done.push(n); await move(n, from); } } catch (e) {
    const name = done.at(-1), bad = [];
    for (const n of done) if (await hash(at(root, n)).catch(() => '') !== await hash(at(keep, n))) await move(n, keep).catch(() => bad.push(n));
    if (bad.length) fail(`書き換えの途中で失敗し、次のファイルを戻せませんでした: ${bad.join('、')}\n元の中身は ${keep} に残しています。`);
    fail(`「${name}」を書き換えられませんでした。ほかのアプリで開いていたら、閉じてからもう一度押してください。元のフォルダは変えていません（${e.code || e.message}）`);
  }
}
const readList = async (dir) => JSON.parse(await readFile(path.join(dir, 'list.json'), 'utf8'));

export async function mergeTask(task) {
  const undo = undoOf(task.id), root = task.project;
  if (!existsSync(root)) fail('元のフォルダが見つかりません');
  // 前の取り込みの途中でKageroが終わっていたら、先に元の姿へ戻す
  if (existsSync(path.join(undo, 'list.json'))) {
    for (const { name, after } of await readList(undo)) {
      if (await hash(at(root, name)) !== after) continue;
      if (existsSync(at(path.join(undo, 'before'), name))) await put(at(path.join(undo, 'before'), name), at(root, name)); else await rm(at(root, name), { force: true });
    }
  }
  if (existsSync(undo)) await rename(undo, `${undo}-old-${Date.now()}`);
  const items = [], overlap = [];
  for (const { name, mark } of await changed(task)) {
    if (hidden(name)) fail(`「${name}」は、AIに見せていない種類のファイルなので、取り込めません。「直して」で、別の名前にするように伝えてください`);
    await guard(root, name);
    const [now, before, after] = await Promise.all([hash(at(root, name)), hash(at(baseOf(task), name)), hash(at(task.worktree, name))]);
    if (now === after) continue;
    if (now !== before) overlap.push(name); else items.push({ name, mark, after });
  }
  if (overlap.length) throw new Overlap(overlap.join('\n'));
  if (!items.length) return { undo: 0 };
  await mkdir(undo, { recursive: true });
  await writeFile(path.join(undo, 'list.json'), JSON.stringify(items));
  await replace(root, items.map((i) => i.name), task.worktree, path.join(undo, 'before'));
  return { undo: 1 };
}

// 元のフォルダの今の姿に、控えと作業場所を合わせる。重なったファイルは今の姿にし、AIがしていた変更は文で渡す
export async function bringLatest(task) {
  const base = baseOf(task), mine = await changed(task), names = [];
  const now = (await walk(task.project, true)).files, old = (await walk(base)).files;
  const touched = new Map(mine.map((f) => [f.name, f]));
  for (const n of new Set([...now.keys(), ...old.keys()])) if (!(await same(at(task.project, n), at(base, n), now.get(n), old.get(n)))) names.push(n);
  const both = names.filter((n) => touched.has(n)), lost = await diffOf(task, both.map((n) => touched.get(n)));
  for (const n of names) for (const dir of [base, task.worktree]) {
    if (now.has(n)) await put(at(task.project, n), at(dir, n)); else await rm(at(dir, n), { force: true });
  }
  return { base_commit: 'copy', note: `次のファイルは、依頼主が直した今の中身に置き換えてあります。あなたがしていた下の変更を、依頼主の直しを消さないように、もう一度入れてください:\n${both.join('\n')}\n\n<前にしていた変更>\n${lost.slice(0, 30_000)}\n</前にしていた変更>` };
}

export async function closeWorktree(task) {
  for (const d of [task.worktree, baseOf(task)]) await rm(d, { recursive: true, force: true, maxRetries: 3 });
}

// 取り込む前の姿に戻す。取り込んだ後にさらに変わっていたら、消してしまわないように断る
export async function undo(task) {
  const dir = undoOf(task.id);
  if (!existsSync(task.project)) fail('元のフォルダが見つかりません');
  const items = await readList(dir).catch(() => fail('戻すための控えが見つかりません')), moved = [];
  for (const { name, after } of items) if (await hash(at(task.project, name)) !== after) moved.push(name);
  if (moved.length) fail(`取り込んだ後に、さらに変わったファイルがあるため、戻していません。元のフォルダは変えていません。\n${moved.join('\n')}`);
  await replace(task.project, items.map((i) => i.name), path.join(dir, 'before'), path.join(dir, 'after'));
}
