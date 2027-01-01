// 会話・タスク・Bot・設定のバックアップ。使用中でも、その時点の内容を1つのファイルにまとめる
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import * as db from './db.js';

const HOME = path.join(db.DATA, 'backups'), NAME = /^kagero-\d{8}-\d{6}\.db$/;
export const folder = () => db.getSetting('backup_dir') || HOME;
const drop = (f) => { try { unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; } }; // rmSyncは、日本語を含む場所でNode 24が落ちる
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export function state() {
  const dir = folder(), list = isDir(dir) ? readdirSync(dir).filter((n) => NAME.test(n)).sort() : [];
  const last = list.length ? statSync(path.join(dir, list.at(-1))).mtimeMs : 0;
  return { dir, last, count: list.length, missing: dir !== HOME && !isDir(dir), same: path.parse(dir).root.toLowerCase() === path.parse(path.resolve(db.DATA)).root.toLowerCase() };
}
export function setFolder(v) {
  const p = String(v ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!p) return db.setSetting('backup_dir', '');
  if (!path.isAbsolute(p) || !isDir(p)) throw new Error('フォルダが見つかりません。場所を確認してください');
  db.setSetting('backup_dir', path.resolve(p));
}
export function create(now = new Date()) {
  const dir = folder();
  if (dir === HOME) mkdirSync(dir, { recursive: true });
  if (!isDir(dir)) throw new Error('バックアップの保存先が見つかりません。ドライブが接続されているか確認してください');
  const n = (v) => String(v).padStart(2, '0');
  const name = `kagero-${now.getFullYear()}${n(now.getMonth() + 1)}${n(now.getDate())}-${n(now.getHours())}${n(now.getMinutes())}${n(now.getSeconds())}.db`;
  const file = path.join(dir, name), part = file + '.part';
  if (existsSync(file)) throw new Error('少し待ってから、もう一度お試しください');
  try { drop(part); db.copyTo(part); renameSync(part, file); }
  catch { try { drop(part); } catch { /* 残っても害はない */ } throw new Error('バックアップを作成できませんでした。保存先の空き容量と、書き込みできるフォルダかを確認してください'); }
  return { name };
}
