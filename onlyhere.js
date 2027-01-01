// 「このフォルダの外は読めない」を、禁止ルールの並びで表す。
// Grok Buildには「ここだけ読める」という指定がなく、読み取りは標準でどこでもできるため。
// 親をたどり、道筋にある名前以外を全部禁止する。
// 注意: [abc] や ? は、Grokの中の判定ごとに意味が違い、中まで読めなくなる。名前と * だけで書く。
import { readdirSync } from 'node:fs';
import path from 'node:path';

const MAX = 27_000; // Windowsのコマンドの長さの上限（約32,000字）に収める

export function outside(dir) {
  const full = path.resolve(dir), { root } = path.parse(full), rules = [];
  for (let at = full, up = '..'; at !== root; at = path.dirname(at), up += '/..') {
    const keep = path.basename(at), low = keep.toLowerCase(), names = new Set();
    for (const name of readdirSync(path.dirname(at))) {
      if (name.toLowerCase() === low) continue;
      let i = 0; // 残す名前と違ってくる所まで
      while (i < name.length && name[i].toLowerCase() === low[i]) i++;
      const head = name.slice(0, i + 1);
      // 残す名前の途中までと同じ名前（task-1 と task-12 など）は、* を付けると残す方まで止まるので、名前そのまま。
      // ルールは大文字と小文字を区別しない
      names.add((i === name.length ? name : /[*?[\]{}!\\]/.test(head) ? name.replace(/[*?[\]{}!\\]/g, '*') : head + '*').toLowerCase());
    }
    const above = path.dirname(at).replaceAll('\\', '/').replace(/\/$/, '');
    const from = above.length < up.length && !/[*?[\]{}!]/.test(above) ? above : up; // 短く書ける方
    rules.push(up, ...[...names].flatMap((n) => [`${from}/${n}`, `${from}/${n}/**`]));
  }
  if (process.platform === 'win32') {
    for (let i = 65; i < 91; i++) { const d = String.fromCharCode(i); if (d !== root[0].toUpperCase()) rules.push(`${d}:/**`); }
    rules.push('//**');
  }
  if (rules.join('').length + rules.length * 15 > MAX) throw new Error('まわりのフォルダが多すぎて、Grok Buildを安全に動かせません。作成担当をClaudeにしてください');
  return rules;
}
