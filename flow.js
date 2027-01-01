// タスクの流れ: 作る → 確認 → 直す(最大2回) → 依頼主の確認待ち。担当はタスクごとに選べる
import * as db from './db.js';
import * as work from './work.js';
import * as agents from './agents.js';
import { killTree } from './proc.js';
import { tell } from './notify.js';
import { order, take } from './rules.js';
import * as research from './research.js';
import { attach } from './skills.js';

const MAX_FIXES = 2;
export const MAX_RUNNING = Math.max(1, Number(process.env.ROOM_PARALLEL) || 3); // 同時に動かすタスクの数
const { MEMBERS } = agents;
const speaker = (task, { who, part }) => ({ user: '依頼主', system: '進行係' }[who]
  || (part && `調査担当${MEMBERS[who].name}`) || `${who === task.maker ? '作成担当' : 'レビュー担当'}${MEMBERS[who].name}`);
const told = (m) => (m.part ? research.wrap(m.text) : attach(m.text, m.steps));
const running = new Map(); // taskId -> { child, stopped }
export const isSearching = (id) => !!running.get(id)?.searching;

export function recover() {
  for (const t of db.tasksWithStatus('working', 'reviewing', 'merging')) {
    db.say(t.id, 'system', 'アプリが途中で終了したため、作業が止まっています。「再試行」で再開できます。');
    db.updateTask(t.id, { status: 'failed' });
    tell('trouble', 'タスクが停止しました', t.title);
  }
  pump();
}

// 同じ契約のAIは使用率も共通なので、土台のAIごとに記録する
const plan = (who) => MEMBERS[who].base || who;
// CodexとAntigravityは問い合わせだけで分かる。Claudeはタスクのたびに届くが、probe指定なら一言話しかけて受け取る
export async function refreshLimits(only, probe = false) {
  const list = Object.entries(MEMBERS).filter(([k, m]) => !m.custom && (m.limits || (probe && m.probe)) && (!only || k === plan(only)));
  const results = await Promise.allSettled(list.map(async ([k, m]) => db.setLimits(k, await (m.limits || m.probe)())));
  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason;
}
// 起動時。Claudeは、まだ有効な記録があれば話しかけない
export function firstLimits() {
  const fresh = db.usageSummary().limits.some((l) => l.who === 'claude' && l.resets_at > Date.now() && l.minutes === 300);
  return refreshLimits(undefined, !fresh);
}

export function pump() {
  for (const t of db.tasksWithStatus('queued')) {
    if (running.size >= MAX_RUNNING) return;
    if (running.has(t.id)) continue;
    const job = { child: null, stopped: false };
    running.set(t.id, job);
    carry(t.id, job)
      .catch((e) => {
        if (job.stopped) return;
        db.say(t.id, 'system', e.message);
        db.updateTask(t.id, { status: 'failed' });
        tell('trouble', 'タスクが停止しました', t.title);
      })
      .finally(() => { running.delete(t.id); pump(); });
  }
}

async function carry(id, job) {
  const report = (who) => ({
    child: (c) => { job.child = c; if (job.stopped) killTree(c); },
    usage: (u) => db.addUsage(id, who, u),
    limits: (l) => db.setLimits(plan(who), l),
  });
  const check = () => { if (job.stopped) throw new Error('stopped'); };
  db.updateTask(id, { status: 'working' });

  if (!db.getTask(id).worktree) {
    const task = db.getTask(id);
    const place = await work.locked(task.project, () => work.openWorktree(task));
    db.updateTask(id, place);
    if (place.say) db.say(id, 'system', place.say);
  }

  for (let fixes = 0; ;) {
    check();
    const said = db.getMessages(id);
    if (research.due(db.getTask(id), said)) {
      const t = db.getTask(id);
      job.searching = true; db.updateTask(id, { status: 'working' });
      try { await research.run(t, said, job, report(t.searcher)); } finally { job.searching = false; }
      check(); refreshLimits(t.searcher).catch(() => {});
      continue; // 調べている間に「調べて」が届いていたら、もう一度
    }
    const inbox = db.pendingMessages(id);
    if (inbox.length) {
      db.updateTask(id, { status: 'working' });
      const t = db.getTask(id);
      const prompt = inbox.map((m) => `【${speaker(t, m)}から】\n${told(m)}`).join('\n\n');
      // 途中で書き換えても効くように、毎回添える
      const notes = t.notes ? `【このプロジェクトで毎回守ること】（下の指示と食い違うときは、下の指示を優先）\n${t.notes}\n\n` : '';
      const asked = inbox.some((m) => m.who === 'user');
      const r = await MEMBERS[t.maker].make(t, notes + prompt + (asked ? `\n\n【返信の書き方】\n${order('t' + id)}` : ''), report(t.maker));
      check();
      db.updateTask(id, { session: r.session });
      take('t' + id, r.text, asked, (text) => db.say(id, t.maker, text));
      refreshLimits(t.maker).catch(() => {});
      await work.commitAll(db.getTask(id), `Kagero 作業: ${db.getTask(id).title}`);
      db.markDelivered(inbox);
      if (db.pendingMessages(id).length) continue; // 作業中に届いた指示を先に反映
    }

    const task = db.getTask(id);
    const diff = await work.diff(task);
    if (task.checker && diff) {
      db.updateTask(id, { status: 'reviewing' });
      // 会話ごと渡す。依頼の文面だけだと、途中で変わった事情を知らずに指摘し続けてしまう
      const talk = db.getMessages(id).map((m) => `【${speaker(task, m)}】\n${told(m)}`).join('\n\n');
      const r = await MEMBERS[task.checker].check(task, talk, diff, report(task.checker));
      refreshLimits(task.checker).catch(() => {});
      check();
      const fix = r.verdict === 'fix';
      const again = fix && fixes < MAX_FIXES;
      db.say(id, task.checker, r.message, again);
      if (again) { fixes++; continue; }
      if (r.verdict === 'ask') db.say(id, 'system', '判断をお願いします。返信すると、作業を再開します。');
      if (fix) db.say(id, 'system', `修正が上限の${MAX_FIXES}回に達しました。指摘が残っています。内容を見て判断してください。`);
    }
    check();
    if (db.pendingMessages(id).length) continue;
    db.updateTask(id, { status: 'waiting' });
    tell('review', 'タスクが確認待ちです', db.getTask(id).title);
    return;
  }
}

const fail = (m) => { throw new Error(m); };

export function message(id, text, skill = null) {
  const t = db.getTask(id);
  if (['done', 'merging'].includes(t.status)) fail('このタスクは完了しています。新しいタスクとして依頼してください');
  db.say(id, 'user', text, true, skill);
  if (['waiting', 'failed', 'stopped'].includes(t.status)) db.updateTask(id, { status: 'queued' });
  pump();
}

export function retry(id) {
  if (!['failed', 'stopped'].includes(db.getTask(id).status)) fail('現在は再開できません');
  db.updateTask(id, { status: 'queued' });
  pump();
}

export function stop(id) {
  if (!['queued', 'working', 'reviewing'].includes(db.getTask(id).status)) fail('現在は実行されていません');
  const job = running.get(id);
  if (job) { job.stopped = true; job.cancel?.(); killTree(job.child); }
  db.say(id, 'system', '停止しました。指示を送るか「再試行」で再開できます。');
  db.updateTask(id, { status: 'stopped' });
}

export async function approve(id) {
  const t = db.getTask(id);
  if (t.status !== 'waiting') fail('確認待ちのタスクではありません');
  db.updateTask(id, { status: 'merging' });
  try {
    const has = await work.diff(t), r = has && await work.locked(t.project, () => work.mergeTask(t));
    db.updateTask(id, { status: 'done', undo: r?.undo || 0 });
    db.say(id, 'system', has ? `OKをもらいました。元のフォルダに取り込みました。${r?.undo ? '「元に戻す」を押すと、取り込む前に戻せます。' : ''}` : 'OKをもらいました。変更はありませんでした。');
  } catch (e) {
    try {
      if (!work.overlapped(e)) throw e;
      const { base_commit, note } = await work.locked(t.project, () => work.bringLatest(t));
      db.updateTask(id, { base_commit });
      db.say(id, 'system', note ? `依頼主が、作業の間に同じファイルを直していました。元のフォルダは変えていません。\n作成担当に合わせてもらい、終わったらもう一度確認をお願いします。\n\n${note}` : `先に取り込んだ変更と、同じ場所が重なりました。元のフォルダは変えていません。\n作成担当に両方の変更を活かす形へ合わせてもらい、終わったらもう一度確認をお願いします。\n\n重なったファイル（<<<<<<< と >>>>>>> の印を残さず整えてください）:\n${e.message}`, true);
      db.updateTask(id, { status: 'queued' });
      pump();
    } catch (err) {
      db.say(id, 'system', err.message);
      db.updateTask(id, { status: 'waiting' });
    }
    return;
  }
  await work.locked(t.project, () => work.closeWorktree(t)).catch((e) => console.error('作業場所の片付けに失敗:', e.message));
}

// 取り込む前の姿に戻す（ふつうのフォルダだけ。Gitのフォルダは、Gitの記録から戻せる）
export async function undo(id) {
  const t = db.getTask(id);
  if (t.status !== 'done' || t.undo !== 1) fail('このタスクは戻せません');
  await work.locked(t.project, async () => {
    if (db.getTask(id).undo !== 1) fail('すでに戻しています');
    await work.undo(t);
    db.updateTask(id, { undo: 2 });
  });
  db.say(id, 'system', '取り込む前の状態に戻しました。');
}
