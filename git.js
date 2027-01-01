// タスクごとの作業場所（git worktree）と取り込み
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './proc.js';
import { DATA, ROOT } from './db.js';

const ME = ['-c', 'user.name=Kagero', '-c', 'user.email=kagero@localhost'];
async function git(cwd, ...args) {
  const r = await run('git', ['-c', 'core.quotepath=false', ...args], { cwd });
  if (r.code !== 0) throw new Error((r.err || r.out).trim() || `git ${args[0]} に失敗しました`);
  return r.out.trimEnd();
}

// 同じフォルダのGit操作が同時に走らないよう、フォルダごとに順番に行う
const chains = new Map();
export function locked(project, fn) {
  const key = project.toLowerCase();
  const next = (chains.get(key) || Promise.resolve()).then(fn);
  chains.set(key, next.catch(() => {}));
  return next;
}

// データの中に置く作業場所や練習用を、外側のGit（Kagero自身など）の一部と間違えないようにする
process.env.GIT_CEILING_DIRECTORIES = [DATA, process.env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter);

const PRACTICE = path.join(DATA, 'practice');
export function ensurePractice() {
  if (existsSync(PRACTICE)) return;
  mkdirSync(PRACTICE, { recursive: true });
  writeFileSync(path.join(PRACTICE, 'README.md'), '# 練習用\n\nKagero を試すためのフォルダです。\n');
}

// Kageroの隣と、data/folders.json に書いた場所（例: ["S:\\projects"]）の中から、Git管理のフォルダを探す
export function listProjects() {
  let extra = [];
  try { extra = JSON.parse(readFileSync(path.join(DATA, 'folders.json'), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error('data/folders.json を読めませんでした: ' + e.message); }
  const found = [path.dirname(ROOT), ...extra].flatMap((parent) => {
    try {
      return readdirSync(parent, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(path.join(parent, d.name, '.git')))
        .map((d) => ({ name: d.name, path: path.join(parent, d.name) }));
    } catch { return []; } // 外したドライブなど
  });
  return [{ name: '練習用', path: PRACTICE }, ...found];
}

// Gitで管理しているフォルダなら、その一番上の場所。ちがえば null（Gitが入っていない、コミットがまだない場合も）
export async function repoOf(dir) {
  if (!path.isAbsolute(dir) || !existsSync(dir)) throw new Error('フォルダが見つかりません');
  let top;
  try { top = await git(dir, 'rev-parse', '--show-toplevel'); } catch (e) {
    if (/dubious ownership/.test(e.message)) throw new Error('Gitの所有者チェックで止まりました。safe.directory の設定が必要です');
    if (e.code === 'ENOENT' || !existsSync(path.join(dir, '.git'))) return null;
    throw e; // Gitのフォルダなのに調べられないときは、ふつうのフォルダとして扱わない
  }
  return git(dir, 'rev-parse', '-q', '--verify', 'HEAD').then(() => path.normalize(top), () => null);
}

export const isDirty = async (dir) => (await git(dir, 'status', '--porcelain', '--untracked-files=no')) !== '';

export async function openWorktree(task) {
  const base_commit = await git(task.project, 'rev-parse', 'HEAD');
  const base_branch = await git(task.project, 'rev-parse', '--abbrev-ref', 'HEAD');
  const branch = `kagero/task-${task.id}-${task.created_at.toString(36)}`;
  const worktree = path.join(DATA, 'worktrees', `task-${task.id}`);
  await git(task.project, 'worktree', 'add', '-b', branch, worktree, base_commit);
  return { base_commit, base_branch, branch, worktree };
}

const merging = (dir) => git(dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').then(() => true, () => false);

export async function commitAll(task, message) {
  await git(task.worktree, 'add', '-A');
  if (await merging(task.worktree)) {
    const r = await run('git', ['-c', 'core.quotepath=false', 'diff', '--cached', '--check'], { cwd: task.worktree });
    if (/leftover conflict marker/.test(r.out)) throw new Error('変更の重なりがまだ残っています。「再試行」で続きを依頼できます。');
  } else if (!(await git(task.worktree, 'status', '--porcelain'))) return false;
  await git(task.worktree, ...ME, 'commit', '-m', message);
  return true;
}

export const diff = (task) => git(task.worktree, 'diff', '--no-ext-diff', task.base_commit, 'HEAD');
export const diffStat = (task) => git(task.worktree, 'diff', '--no-ext-diff', '--stat=100', task.base_commit, 'HEAD');

// 右の列に出す、今のブランチと変更したファイル。base は比べる元のコミット
const look = (dir, ...args) => git(dir, '--no-optional-locks', ...args);
export async function status(dir, base = 'HEAD') {
  const [branch, changed, added] = await Promise.all([look(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
    look(dir, 'diff', '--name-status', '--no-renames', base), look(dir, 'ls-files', '--others', '--exclude-standard')]);
  const rows = (s) => s.split('\n').filter(Boolean);
  return { branch, files: [...rows(changed).map((l) => { const [mark, name] = l.split('\t'); return { mark, name }; }), ...rows(added).map((name) => ({ mark: 'A', name }))] };
}
export async function changes(dir, base = 'HEAD') {
  const { files } = await status(dir, base), added = (await look(dir, 'ls-files', '--others', '--exclude-standard')).split('\n').filter(Boolean);
  if (!files.length) return { stat: '', diff: '' };
  const d = await look(dir, 'diff', '--no-ext-diff', base);
  return { stat: files.map((f) => `${{ A: '追加', D: '削除' }[f.mark] || '変更'}  ${f.name}`).join('\n'),
    diff: d.slice(0, 500_000) + (added.length ? `\n\n（追加した${added.length}ファイルは、まだGitに入っていないため、名前だけ表示しています）` : '') };
}

export class Overlap extends Error {}

export async function mergeTask(task) {
  const now = await git(task.project, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (now !== task.base_branch) throw new Error(`元のフォルダのブランチが「${task.base_branch}」から「${now}」に変わっています`);
  if (await isDirty(task.project)) throw new Error('元のフォルダに未保存（未コミット）の変更があります。先にコミットしてください');
  try {
    await git(task.project, ...ME, 'merge', '--no-ff', '-m', `Kagero: ${task.title}`, task.branch);
  } catch (e) {
    const files = await git(task.project, 'diff', '--name-only', '--diff-filter=U').catch(() => '');
    await git(task.project, 'merge', '--abort').catch(() => {});
    if (files) throw new Overlap(files);
    throw new Error(`取り込めませんでした。元のフォルダは変えていません。\n${e.message}`);
  }
}

// 元のフォルダの最新を作業場所に合わせ、重なった箇所を残す（元のフォルダは変えない）
export async function bringLatest(task) {
  const latest = await git(task.project, 'rev-parse', 'HEAD');
  const r = await run('git', [...ME, 'merge', '--no-ff', '--no-commit', latest], { cwd: task.worktree });
  if (r.code !== 0 && !(await merging(task.worktree))) throw new Error(`最新に合わせられませんでした\n${(r.err || r.out).trim()}`);
  return { base_commit: latest, note: '' };
}

export async function closeWorktree(task) {
  await git(task.project, 'worktree', 'remove', task.worktree);
  await git(task.project, 'branch', '-d', task.branch);
}
