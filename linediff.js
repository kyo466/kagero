// 2つの文章の違いを、行ごとに出す（Gitを使わないフォルダ用）
const MAX_D = 2000; // これより違いが多いときは、まるごと入れ替えとして見せる
function middle(a, b) { // Myersの方法。戻り値は [印, 行] の並び
  const n = a.length, m = b.length, max = Math.min(n + m, MAX_D), off = max + 1;
  if (!n || !m) return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  let v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2)); // 中心は d + 1
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      while (x < n && x - k < m && x - k >= 0 && a[x] === b[x - k]) x++;
      v[off + k] = x;
      if (x >= n && x - k >= m) {
        const out = [];
        let px = n, py = m;
        for (let e = d; e > 0; e--) {
          const w = trace[e], c = e + 1, kk = px - py;
          const up = kk === -e || (kk !== e && w[c + kk - 1] < w[c + kk + 1]), pk = up ? kk + 1 : kk - 1, sx = w[c + pk], sy = sx - pk;
          const ex = up ? sx : sx + 1;
          while (px > ex) { out.push([' ', a[--px]]); py--; }
          out.push(up ? ['+', b[--py]] : ['-', a[--px]]);
          px = sx; py = sy;
        }
        while (px > 0) out.push([' ', a[--px]]);
        return out.reverse();
      }
    }
  }
  return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
}
export function lineDiff(before, after, around = 3) {
  const split = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n')), a = split(before), b = split(after);
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a.at(-1 - e) === b.at(-1 - e)) e++;
  const ops = [...a.slice(0, s).map((l) => [' ', l]), ...middle(a.slice(s, a.length - e), b.slice(s, b.length - e)), ...a.slice(a.length - e).map((l) => [' ', l])];
  const keep = new Uint8Array(ops.length);
  ops.forEach(([t], i) => { if (t !== ' ') keep.fill(1, Math.max(0, i - around), i + around + 1); });
  const out = [];
  let na = 1, nb = 1;
  for (let i = 0; i < ops.length;) {
    if (!keep[i]) { na++; nb++; i++; continue; }
    const at = out.length, ha = na, hb = nb;
    for (; i < ops.length && keep[i]; i++) { const [t, l] = ops[i]; if (t !== '+') na++; if (t !== '-') nb++; out.push(t + l.replace(/\r$/, '')); }
    out.splice(at, 0, `@@ -${ha},${na - ha} +${hb},${nb - hb} @@`);
  }
  return out.join('\n');
}
