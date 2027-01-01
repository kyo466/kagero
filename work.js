// 作業場所と取り込みの入り口。Gitで管理しているフォルダは git.js、ふつうのフォルダは copy.js を使う
import path from 'node:path';
import * as git from './git.js';
import * as copy from './copy.js';

export const isPlain = (task) => task.base_commit === 'copy';
const of = (task) => (isPlain(task) ? copy : git);
export const locked = git.locked;
export const overlapped = (e) => e instanceof git.Overlap || e instanceof copy.Overlap;

export async function checkProject(dir) {
  const top = await git.repoOf(dir);
  if (!top) await copy.check(dir);
  return top || path.resolve(dir); // 区切りの向きや最後の \\ の違いで、別のフォルダにしない
}
// 戻り値の say は、始めるときに知らせること
export async function openWorktree(task) {
  if (await git.repoOf(task.project)) {
    const r = await git.openWorktree(task);
    return { ...r, say: (await git.isDirty(task.project)) ? '元のフォルダに未コミットの変更があります。その変更は含めずに、最後のコミットから作業します。' : '' };
  }
  const r = await copy.openWorktree(task), s = r.secrets;
  return { ...r, say: s.length ? `秘密鍵やパスワードを含む可能性があるファイルは、AIに渡していません: ${s.slice(0, 5).join('、')}${s.length > 5 ? ` ほか${s.length - 5}件` : ''}` : '' };
}
export const commitAll = (task, message) => of(task).commitAll(task, message);
export const diff = (task) => of(task).diff(task);
export const diffStat = (task) => of(task).diffStat(task);
export const mergeTask = (task) => of(task).mergeTask(task);
export const bringLatest = (task) => of(task).bringLatest(task);
export const closeWorktree = (task) => of(task).closeWorktree(task);
export const undo = (task) => copy.undo(task);

// 右の列用。task があればAIの変更、なければ元のフォルダの変更（ふつうのフォルダは、比べるものがないので null）
export async function status(dir, task) {
  if (task) return isPlain(task) ? copy.status(task) : { ...(await git.status(task.worktree, task.base_commit)), branch: task.base_branch };
  return (await git.repoOf(dir)) ? git.status(dir) : null;
}
export async function changes(dir, task) {
  if (task) return isPlain(task) ? copy.changes(task) : git.changes(task.worktree, task.base_commit);
  return (await git.repoOf(dir)) ? git.changes(dir) : { stat: '', diff: '' };
}
