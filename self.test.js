// Botが自分の設定を把握し、変更は本人のOKを待つ（AIは偽物）
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.ROOM_DATA = mkdtempSync(path.join(tmpdir(), 'self-test-'));
let seen = null, want = []; const M = {};
const rpc = async (g, method, params) => (await (await fetch(g.url, { method: 'POST', headers: { authorization: 'Bearer ' + g.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
const chat = async (system, talk, { gate }) => {
  seen = { system, talk, out: [], tools: gate ? (await rpc(gate, 'tools/list')).tools.map((t) => t.name) : [] };
  for (const [n, a] of want) seen.out.push(await rpc(gate, 'tools/call', { name: 't0_' + n, arguments: a }));
  want = []; return 'はい';
};
Object.assign(M, { claude: { name: 'Claude', chat, tools: true }, codex: { name: 'Codex', chat }, gemma: { name: 'gemma4', chat } });
let drawable = true;
mock.module('./agents.js', { namedExports: { MEMBERS: M } });
mock.module('./comfy.js', { namedExports: { ready: () => drawable, state: () => ({ on: drawable }), SIZES: {} } });
const db = await import('./db.js'), bots = await import('./bots.js'), jobs = await import('./jobs.js'), tools = await import('./tools.js'), self = await import('./self.js');
const wp = db.addTool({ kind: 'wordpress', name: '日誌', url: 'https://example.com/', login: 'x', secret: await (await import('./secret.js')).lock('ひみつ') });
const WEEK = { type: 'week', time: '05:00', days: '1111111' };
function make({ paused = true, ...o } = {}) {
  const id = bots.create({ name: '記者', role: 'r', ai: 'claude', tools: [wp], ...o });
  jobs.save(id, { kind: 'ask', prompt: '記事を書いて\n2行目', sched: WEEK }, true);
  if (paused) jobs.act(id, { id: jobs.view(id)[0].id, action: 'pause' }, true);
  return id;
}
async function idle(id) { for (let i = 0; i < 300 && db.getBot(id).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5)); }
async function say(id, ...calls) { want = calls; bots.message(id, 'お願い'); await idle(id); return db.listProposals(id).at(-1); }
const job = (id) => jobs.view(id)[0], n = (id) => job(id).id;

test('自分の設定と画面を知っている。パスワードは渡さない', async () => {
  const id = make({ auto: { tool: wp, reviewer: 'codex' } }); await say(id);
  assert.match(seen.system, /自動投稿: オン（投稿先: 日誌、レビュー担当: Codex、アイキャッチ画像: シンプルな図）/);
  assert.match(seen.system, /「記事を書いて」毎日 05:00。一時停止中/); assert.match(seen.system, /名前のすぐ下にある細い帯/); assert.doesNotMatch(seen.system, /ひみつ/);
  const g = make({ ai: 'gemma' }); await say(g); assert.match(seen.system, /使うAI: gemma4/); assert.doesNotMatch(seen.system, /change_settings/); assert.deepEqual(seen.tools, []);
});
test('スマホ連携の状態を知っている。端末の名前は渡さない', async () => {
  const id = make(); await say(id); assert.match(seen.system, /スマホ連携: 接続済みの端末はない/); assert.match(seen.system, /tailscale serve --bg 4680/); assert.doesNotMatch(seen.system, /わからないと伝えます/);
  db.addDevice({ id: 'd1', name: 'himitsu-phone', os: 'android' }); await say(id); assert.match(seen.system, /待っている端末が1台/);
  db.allowDevice('d1', true); await say(id); assert.match(seen.system, /接続済みの端末が1台/); assert.doesNotMatch(seen.system, /himitsu/);
});
test('予約の再開と自動投稿を頼むと、OKを押したときだけ変わる', async () => {
  const id = make(), p = await say(id, ['change_settings', { schedule: { number: 0 } }], ['change_settings', { schedule: { number: n(id), enabled: true, time: '7:30', days: ['月', '水'], prompt: '開発日誌を書いて' }, autopost: { on: true, image: 'comfy' } }], ['change_settings', { autopost: { on: true } }]);
  assert.ok(seen.out[0].isError); assert.ok(!seen.out[1].isError); assert.ok(seen.out[2].isError, '1回の返事で1つだけ'); assert.equal(db.listProposals(id).length, 1);
  assert.equal(p.kind, 'self'); assert.equal(p.status, 'waiting'); assert.equal(p.args.title, '自動投稿をオン、予約を再開、予約の時刻を変更、依頼文を変更');
  assert.match(p.args.body, /毎日 05:00 → 月・水 07:30/); assert.match(p.args.body, /開発日誌を書いて/); assert.match(p.args.body, /OKを待たずに「日誌」に公開されます/);
  assert.equal(job(id).enabled, 0); assert.equal(db.getBot(id).auto, '');
  await tools.decide(id, p.id, 'ok');
  const j = job(id); assert.equal(j.enabled, 1); assert.deepEqual(JSON.parse(j.sched), { type: 'week', time: '07:30', days: '0101000' }); assert.equal(j.prompt, '開発日誌を書いて'); assert.ok(j.next_at > Date.now());
  assert.deepEqual(JSON.parse(db.getBot(id).auto), { tool: wp, reviewer: 'codex', image: 'comfy' }); assert.equal(db.listProposals(id)[0].status, 'done');
  await assert.rejects(tools.decide(id, p.id, 'ok'), /すでに完了/);
  await say(id); assert.match(JSON.stringify(seen.talk), /設定変更の確認/); assert.match(seen.system, /動いている。次は/);
});
test('キャンセルと、出した後に設定が変わったときは、変えない', async () => {
  const id = make(), ask = () => say(id, ['change_settings', { schedule: { number: n(id), enabled: true } }]);
  let p = await ask(); await tools.decide(id, p.id, 'cancel'); assert.equal(job(id).enabled, 0);
  p = await ask(); jobs.save(id, { id: n(id), kind: 'ask', prompt: '別の依頼', sched: WEEK }, true); await tools.decide(id, p.id, 'ok');
  assert.equal(db.getProposal(p.id).status, 'failed'); assert.equal(job(id).enabled, 0); assert.equal(job(id).prompt, '別の依頼');
  p = await ask(); await assert.rejects(tools.decide(id, p.id, 'ok', { how: 'publish' }), /できません/);
  await assert.rejects(tools.decide(make(), p.id, 'ok'), /見つかりません/); assert.equal(job(id).enabled, 0);
});
test('変えられないものは、断って理由を返す', () => {
  const id = make(), bare = make({ tools: [] }), bad = (a, re, b = id) => assert.throws(() => self.check(a, b), re);
  bad({}, /変えるところはありません/); bad({ schedule: { number: n(id), enabled: false } }, /変えるところはありません/); bad({ schedule: { number: n(bare), enabled: true } }, /その番号の予約はありません/);
  bad({ schedule: { number: n(id), time: '25:00' } }, /時刻/); bad({ schedule: { number: n(id), days: [] } }, /曜日/); bad({ schedule: { number: n(id), prompt: ' ' } }, /依頼文/);
  bad({ autopost: { on: true } }, /投稿先がありません/, bare); bad({ autopost: { on: true, reviewer: 'claude' } }, /別のメンバー/);
  drawable = false; bad({ autopost: { on: true, image: 'comfy' } }, /ComfyUIに接続していません/); drawable = true;
  jobs.save(bare, { kind: 'run', title: '控え', command: 'echo 1', minutes: 5, read: 'never', notify: 'fail', sched: WEEK }, true); const run = jobs.view(bare).find((j) => j.kind === 'run');
  bad({ schedule: { number: run.id, enabled: false } }, /PCのコマンド/, bare);
});
test('スケジュールの返事では、設定を変える道具を渡さない', async () => {
  const id = make(); bots.post(id, 'job', '記事を書いて'); await idle(id);
  assert.ok(!seen.tools.some((t) => /change_settings|read_schedule/.test(t))); assert.doesNotMatch(seen.system, /change_settings/);
});
test('依頼文は、変える前に全文を読める', async () => {
  const id = make(); await say(id, ['read_schedule', { number: n(id) }]); assert.match(seen.out[0].content[0].text, /記事を書いて\n2行目/);
});
