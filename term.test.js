// 本物のPowerShellで、右の列のターミナルを確かめる
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'term-test-')));
process.env.ROOM_DATA = path.join(root, 'data');
mkdirSync(path.join(root, 'sub'));
const term = await import('./term.js');
after(() => term.closeAll());
const get = (id) => term.list().find((t) => t.id === id);
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('待っても来ない: ' + what); };
const all = (id) => { const r = term.read(id); return r.text + r.tail; };
// 直前のコマンドの分だけを返す
async function go(id, cmd) { term.input(id, cmd); await until(() => !get(id).busy, cmd); const r = term.read(id); return r.text.slice(r.at - r.from).slice(r.text.slice(r.at - r.from).indexOf('> ' + cmd) + cmd.length + 2).trim(); }

test('変数とフォルダを覚え、日本語と表をそのまま出す', async () => {
  const id = term.open('p', root);
  assert.equal(await go(id, '$a = "日本語"; $a'), '日本語');
  assert.equal(await go(id, 'cd sub'), '');
  assert.equal(get(id).cwd, path.join(root, 'sub'));
  assert.equal(await go(id, '$a\n(Get-Location).Path'), `日本語\n${path.join(root, 'sub')}`);
  assert.match(await go(id, '[pscustomobject]@{a=1;b=2}'), /a b\n- -\n1 2/);
  assert.equal(await go(id, 'node -e "console.log(\'a\\n    b\')"'), 'a\n    b');
  assert.match(all(id), /PS .*sub> \$a/);
  assert.doesNotMatch(all(id), /scriptblock|KGTrue/);
});
test('失敗が分かり、書き間違いでも続けられる', async () => {
  const id = term.open('p', root);
  assert.match(await go(id, 'cmd /c exit 3'), /終了コード 3/); assert.equal(get(id).ok, false);
  assert.match(await go(id, 'Get-Item C:\\ない場所'), /存在しない/); assert.equal(get(id).ok, false);
  assert.match(await go(id, 'if('), /if/); assert.doesNotMatch(all(id), /FromBase64String\('/);
  assert.equal(await go(id, 'echo ok'), 'ok'); assert.equal(get(id).ok, true);
});
test('途中の質問に返事ができ、少しずつ出る', async () => {
  const id = term.open('p', root);
  term.input(id, 'node -e "process.stdout.write(\'名前? \');process.stdin.once(\'data\',d=>{console.log(\'got \'+d);process.exit()})"');
  await until(() => term.read(id).tail === '名前? ', '質問');
  assert.equal(get(id).busy, true);
  term.input(id, '太郎');
  await until(() => !get(id).busy, '返事');
  assert.match(all(id), /got 太郎/);
});
test('止めると子も終わり、同じフォルダで続けられる', async () => {
  const id = term.open('p', path.join(root, 'sub'));
  term.input(id, 'node -e "console.log(process.pid);setInterval(()=>{},1000)"');
  await until(() => /^\d+$/m.test(all(id)), 'pid');
  const pid = Number(all(id).match(/^(\d+)$/m)[1]);
  term.stop(id);
  assert.equal(get(id).busy, false);
  assert.throws(() => term.stop(id), /実行されていません/);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, '子の終了');
  assert.equal(await go(id, '(Get-Location).Path'), path.join(root, 'sub'));
  await go(id, 'exit').catch(() => {});
  assert.equal(await go(id, 'echo again'), 'again');
});
test('長い出力は末尾だけ残し、続きだけを読める', async () => {
  const id = term.open('p', root);
  await go(id, 'node -e "for(let i=0;i<30000;i++)console.log(\'line\'+i)"');
  const r = term.read(id);
  assert.ok(r.from > 0 && r.text.length <= 200_000 && r.text.includes('line29999'));
  assert.equal(term.read(id, r.end).text, '');
});
test('使えないコマンドと、開きすぎを断る', () => {
  const id = term.open('p', root);
  for (const c of ['vim a', 'claude', 'python']) assert.throws(() => term.input(id, c), /まだ使えません/);
  assert.throws(() => term.input(id, ' '), /入力/);
  assert.throws(() => { for (;;) term.open('p', root); }, /8個まで/);
  assert.throws(() => term.open('p', path.join(root, 'none')), /見つかりません/);
  for (const t of term.list()) term.close(t.id);
  assert.equal(term.list().length, 0);
});
