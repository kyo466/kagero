// Botに渡す説明と、本物の画面がずれていないか
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GUIDE } from './guide.js';

const html = readFileSync('public/index.html', 'utf8'), ui = ['public/index.html', 'public/app.js', 'server.js', 'desktop.js'].map((f) => readFileSync(f, 'utf8')).join('\n');
test('説明に出てくる「」の言葉は、画面に実在する', () => {
  const words = [...new Set([...GUIDE.matchAll(/「([^」]+)」/g)].map((m) => m[1]))]; assert.ok(words.length > 100, String(words.length));
  assert.deepEqual(words.filter((w) => !ui.includes(w)), []);
});
test('画面の見出し、ボタン、入力欄は、すべて説明に書いてある（増やしたら、guide.js にも書く）', () => {
  const clean = (s) => s.replace(/<small[\s\S]*?<\/small>|<svg[\s\S]*?<\/svg>|<b [\s\S]*?<\/b>/g, '').replace(/<[^>]+>/g, '').trim();
  const labels = [...html.matchAll(/<(button|h1|h2|h3|legend|summary|label)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => clean(m[2])).filter((s) => /[ぁ-んァ-ヶ一-龠A-Za-z]/.test(s));
  // 押せば分かるもの、選択肢の中身、窓の題名
  const plain = new Set(['キャンセル', '閉じる', '戻る', '参照…', '更新をキャンセル', 'システム', 'ライト', 'ダーク', 'ブルー', 'グリーン', 'パープル', 'オレンジ', 'ピンク', '標準', '大', '特大', '確認待ち', 'Botの確認欄', 'スケジュールの結果', 'Kageroの更新', 'タスクを依頼', '公開する日時を予約', '外部ツールを追加', '次からも守ること', '変更内容', 'メンバーを追加', 'Botがまだありません', 'Botを作成']);
  assert.ok(labels.length > 80, String(labels.length));
  assert.deepEqual([...new Set(labels)].filter((l) => !plain.has(l) && !GUIDE.includes(l)), []);
});
