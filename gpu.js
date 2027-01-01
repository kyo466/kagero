// グラフィックボードを使う重い処理（ローカルLLMとComfyUI）を、1つずつ順番に動かす
// letGo = メモリを空ける処理。使う側が切り替わるときに、前の側のものを呼ぶ
let line = Promise.resolve(), last = null;
export function gpu(work, letGo) {
  const mine = line.then(async () => {
    if (last && last !== letGo) await Promise.resolve().then(last).catch(() => {});
    last = letGo;
    return work();
  });
  line = mine.catch(() => {});
  return mine;
}
