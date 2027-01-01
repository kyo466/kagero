// 外観と送信キー。選んだ内容は、この端末のブラウザにだけ残す。描き始める前に読み込み、ちらつきを防ぐ
const LOOK = { theme: ['auto', 'light', 'dark'], color: ['blue', 'green', 'violet', 'orange', 'pink'], size: ['normal', 'large', 'huge'], send: ['ctrl', 'enter'] };
const look = {};
for (const [k, list] of Object.entries(LOOK)) {
  let v; try { v = localStorage.getItem('look-' + k); } catch { /* 覚えられないだけ */ }
  look[k] = list.includes(v) ? v : list[0];
  document.documentElement.dataset[k] = look[k];
}
function setLook(k, v) {
  if (!LOOK[k]?.includes(v)) return;
  look[k] = document.documentElement.dataset[k] = v;
  try { localStorage.setItem('look-' + k, v); } catch { /* 同上 */ }
}
