import http from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import * as db from './db.js';
import * as git from './git.js';
import * as work from './work.js';
import { pickFolder } from './picker.js';
import * as flow from './flow.js';
import * as bots from './bots.js';
import * as jobs from './jobs.js';
import * as term from './term.js';
import { check } from './gate.js';
import * as members from './members.js';
import { MEMBERS } from './agents.js';
import * as comfy from './comfy.js';
import { MAX_MB, TOO_BIG } from './files.js';
import * as tools from './tools.js';
import * as rules from './rules.js';
import * as skills from './skills.js';
import * as startup from './startup.js';
import * as backup from './backup.js';
import * as notify from './notify.js';
import * as update from './update.js';
import * as release from './release.js';
import { cursorApp, openInCursor } from './cursor.js';

// デスクトップアプリから起動されたとき。この印を残すと、ターミナルなどで開いたほかのアプリに影響するので外す
delete process.env.ELECTRON_RUN_AS_NODE;
const HOW = process.env.KAGERO_RESTART, TRIAL = !!process.env.KAGERO_TRIAL; // だれが起動し直してくれるか / 更新の前の試し起動か
delete process.env.KAGERO_RESTART; delete process.env.KAGERO_TRIAL;
if (process.send) { process.on('message', (m) => { if (m === 'quit') process.exit(0); }); process.on('disconnect', () => process.exit(0)); }
const PORT = Number(process.env.PORT) || 4680;
const PUB = path.join(db.ROOT, 'public');
const explore = (dir) => spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
const FILES = {
  '/icon-180.png': ['icon-180.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'], '/manifest.json': ['manifest.json', 'application/manifest+json'],
  '/': ['index.html', 'text/html'], '/look.js': ['look.js', 'text/javascript'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
  ...Object.fromEntries(readdirSync(path.join(PUB, 'icons')).filter((f) => f.endsWith('.svg')).map((f) => ['/icons/' + f, ['icons/' + f, 'image/svg+xml']])) }; // 各社のアイコン

// ---- 更新 ----
let posts = 0; // 処理している途中の操作
const busy = () => posts > 0 || db.listTasks().some((t) => ['queued', 'working', 'reviewing', 'merging'].includes(t.status))
  || db.listBots().some((b) => b.status === 'thinking' || bots.isDrawing(b.id)) || jobs.all().some((j) => j.running) || term.list().some((t) => t.busy);
const RESTART = { app: (shell) => process.send({ restart: shell ? 'app' : 'server' }, () => process.exit(0)), bat: () => process.exit(75) };
const news = TRIAL ? null : update.watch({ root: db.ROOT, busy, restart: RESTART[HOW], changed: db.touch });
const site = TRIAL ? null : release.start({ changed: db.touch }); // ZIPで入れた人への、最新版のお知らせ

const WAIT = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Kagero</title>
<h1>接続を待っています</h1><p>PCでKageroを開き、「メンバー」の「スマホ連携」で、この端末の「接続」を押してください。</p><p>接続すると、この画面は自動で切り替わります。</p></html>`;

async function body(req, max = 100_000, over = '文章が長すぎます') {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Error('データの形式が正しくありません');
  let s = '';
  req.setEncoding('utf8');
  for await (const c of req) { s += c; if (s.length > max) throw new Error(over); }
  return JSON.parse(s || '{}');
}
// スキルを選んでいれば、言葉がなくても送れる
const words = (b, skill, files = []) => (String(b.text ?? '').trim() ? text(b.text) : files.length ? '添付したファイルを確認してください。' : skill ? skills.JUST : text(b.text));
const text = (v) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error('内容を入力してください'); return s; };

// 右の列が指す場所。id は 'tタスク' 'bBot' 'pプロジェクト' の番号。task = 途中のタスク（変更は、AIの作業場所のものを見せる）
function place(id) {
  const n = Number(String(id).slice(1)), kind = String(id)[0];
  const home = { key: 'home', name: 'なし', folder: homedir(), dir: '', task: null };
  if (kind === 't') {
    const t = db.getTask(n);
    if (!t) throw new Error('見つかりません');
    const open = t.worktree && t.status !== 'done' && existsSync(t.worktree);
    return { key: t.project.toLowerCase(), name: t.project_name || path.basename(t.project), folder: t.project, dir: t.project, task: open ? t : null };
  }
  const p = kind === 'p' ? db.getProject(n) : kind === 'b' ? db.getProject(db.getBot(n)?.project_id ?? 0) : null;
  if (!p) { if (kind === 'b') return home; throw new Error('見つかりません'); }
  return { key: p.path.toLowerCase(), name: p.name, folder: p.path, dir: p.path, task: null };
}

async function api(req, res, url, local) {
  const json = (v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/tasks') return json({ tasks: db.listTasks(), limit: flow.MAX_RUNNING });
  if (req.method === 'GET' && p === '/api/members') {
    return json(members.list());
  }
  if (req.method === 'GET' && p === '/api/update') return json(news ? { ...news.state(), latest: site.latest(), version: site.state().version } : {});
  if (req.method === 'POST' && p === '/api/update') {
    if (!local) return json({ error: '更新は、PCの画面でのみ行えます' }, 403);
    if ((await body(req)).on === true) news.start(); else news.cancel();
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/devices') return json({ local, list: db.listDevices() });
  if (req.method === 'POST' && p === '/api/devices') {
    if (!local) return json({ error: 'スマホの接続と切断は、PCの画面でのみ行えます' }, 403);
    const b = await body(req);
    db.allowDevice(String(b.id), b.allowed === true);
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/tools') return json(tools.list());
  if (req.method === 'POST' && (p === '/api/tools' || p === '/api/tools/remove' || p === '/api/tools/model')) {
    if (!local) return json({ error: '外部ツールの追加と切断は、PCの画面でのみ行えます' }, 403);
    const b = await body(req);
    if (p === '/api/tools') return json(await tools.add(b));
    if (p === '/api/tools/model') comfy.setModel(b.model); else tools.remove(Number(b.id));
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/skills') return json(db.listSkills());
  if (req.method === 'GET' && p === '/api/rules') return json(db.listRules());
  if (req.method === 'POST' && p === '/api/rules') { rules.act(await body(req)); return json({ ok: true }); }
  if (req.method === 'POST' && p === '/api/skills') return json({ id: skills.save(await body(req)) });
  if (req.method === 'POST' && p === '/api/skills/remove') { skills.remove(Number((await body(req)).id)); return json({ ok: true }); }
  // 下書きを待っている画面が閉じられたら、AIも止める
  const makeDraft = async (kind, id) => json(await skills.draft(kind, id, (stop) => res.on('close', () => { if (!res.writableEnded) stop(); })));
  if (req.method === 'GET' && p === '/api/pictures') return json({ on: comfy.ready(), tool: true });
  if (p === '/api/settings' || p.startsWith('/api/settings/')) {
    if (!local) return json({ error: '通知、起動、データの設定は、PCの画面でのみ行えます' }, 403);
    if (req.method === 'GET' && p === '/api/settings') return json({ startup: startup.state(), backup: backup.state(), notify: notify.state(), release: site?.state() });
    if (req.method !== 'POST') return json({ error: '見つかりません' }, 404);
    const b = await body(req);
    if (p === '/api/settings/startup') await startup.set(b.on === true);
    else if (p === '/api/settings/release') site.set(b.on === true);
    else if (p === '/api/settings/release/check') return json(await site.now());
    else if (p === '/api/settings/notify') await notify.connect(b.kind, b.url);
    else if (p === '/api/settings/notify/off') notify.disconnect(b.kind);
    else if (p === '/api/settings/notify/test') await notify.test(b.kind);
    else if (p === '/api/settings/notify/topic') notify.setTopic(b.topic, b.on === true);
    else if (p === '/api/settings/folder') backup.setFolder(b.path);
    else if (p === '/api/settings/backup') return json(backup.create());
    else if (p === '/api/settings/open') { const dir = b.what === 'data' ? db.DATA : backup.folder(); if (!existsSync(dir)) throw new Error(b.what === 'data' ? 'フォルダが見つかりません' : 'まだバックアップがありません'); explore(dir); }
    else return json({ error: '見つかりません' }, 404);
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/engines') return json(await members.status());
  if (req.method === 'GET' && p === '/api/models') return json(await members.models(url.searchParams.get('base')));
  if (req.method === 'POST' && p === '/api/members') { await members.add(await body(req)); return json({ ok: true }); }
  if (req.method === 'POST' && p === '/api/members/remove') { members.remove((await body(req)).id); return json({ ok: true }); }
  if (req.method === 'GET' && p === '/api/folders') return json(git.listProjects());
  if (req.method === 'GET' && p === '/api/jobs') return json(jobs.all());
  if (req.method === 'GET' && p === '/api/projects') return json(db.listProjects());
  if (req.method === 'POST' && p === '/api/projects') return json({ id: db.addProject(await work.checkProject(text((await body(req)).path))) });
  const pm = req.method === 'POST' && p.match(/^\/api\/projects\/(\d+)(\/remove)?$/);
  if (pm) {
    const id = Number(pm[1]), b = await body(req);
    if (!db.getProject(id)) return json({ error: '見つかりません' }, 404);
    if (pm[2]) { db.removeProject(id); return json({ ok: true }); }
    const name = String(b.name ?? '').trim(), notes = String(b.notes ?? '').trim();
    if (!name || name.length > 40) throw new Error('名前は1〜40文字で入力してください');
    if (notes.length > 4000) throw new Error('「指示」は4000文字までです');
    db.updateProject(id, { name, notes });
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/place') {
    const w = place(url.searchParams.get('id')), info = { key: w.key, name: w.name, folder: w.folder, working: !!w.task, cursor: local && w.key !== 'home' && !!cursorApp(), git: null, error: '' };
    if (!w.dir) return json(info);
    try {
      if (!existsSync(w.folder)) throw new Error('フォルダが見つかりません');
      const s = await work.status(w.dir, w.task);
      info.git = s && { branch: s.branch, files: s.files.slice(0, 200), count: s.files.length };
    } catch (e) { info.error = e.message; }
    return json(info);
  }
  if (req.method === 'GET' && p === '/api/place/diff') {
    const w = place(url.searchParams.get('id'));
    return json(w.dir ? await work.changes(w.dir, w.task) : { stat: '', diff: '' });
  }
  // ここから下は、PCで何でもできてしまうので、PCの画面からだけ
  if (p === '/api/place/open' || p === '/api/place/cursor' || p === '/api/folders/pick' || p.startsWith('/api/terms')) {
    if (!local) return json({ error: 'ターミナルとフォルダを開く操作は、PCの画面でのみ行えます' }, 403);
    if (req.method === 'GET' && p === '/api/terms') return json(term.list());
    const tm = p.match(/^\/api\/terms\/(\d+)(?:\/(input|stop|close))?$/), id = Number(tm?.[1]);
    if (req.method === 'GET' && tm && !tm[2]) return json(term.read(id, Number(url.searchParams.get('from')) || 0));
    if (req.method !== 'POST') return json({ error: '見つかりません' }, 404);
    const b = await body(req);
    if (p === '/api/folders/pick') return json({ path: await pickFolder() });
    if (p === '/api/place/open' || p === '/api/place/cursor') {
      const dir = place(b.id).folder;
      if (!existsSync(dir)) throw new Error('フォルダが見つかりません');
      if (p === '/api/place/cursor') { await openInCursor(dir); return json({ ok: true }); }
      explore(dir);
      return json({ ok: true });
    }
    if (p === '/api/terms') { const w = place(b.id); return json({ id: term.open(w.key, w.folder) }); }
    if (!tm?.[2]) return json({ error: '見つかりません' }, 404);
    if (tm[2] === 'input') term.input(id, b.line); else if (tm[2] === 'stop') term.stop(id); else term.close(id);
    return json({ ok: true });
  }
  if (req.method === 'GET' && p === '/api/usage') return json(db.usageSummary());
  if (req.method === 'POST' && p === '/api/usage/refresh') { await body(req); await flow.refreshLimits(undefined, true); return json({ ok: true }); }
  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('retry: 2000\n\n');
    const off = db.onChange((id) => res.write(`data: ${id}\n\n`));
    const offTerm = local ? term.onOutput((id) => res.write(`event: term\ndata: ${id}\n\n`)) : () => {};
    const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { off(); offTerm(); clearInterval(beat); });
    return;
  }
  if (req.method === 'POST' && p === '/api/tasks') {
    const b = await body(req);
    const prompt = text(b.prompt);
    const skill = skills.pick(b.skill);
    const project = await work.checkProject(text(b.project));
    const title = prompt.split('\n')[0].slice(0, 40);
    const { maker, checker = '', searcher = '' } = b;
    if (!Object.hasOwn(MEMBERS, maker) || !MEMBERS[maker].make || MEMBERS[maker].removed) throw new Error('作成担当を選んでください');
    if (checker && (!Object.hasOwn(MEMBERS, checker) || !MEMBERS[checker].check || MEMBERS[checker].removed || checker === maker)) throw new Error('レビュー担当は、作成担当と別のメンバーを選んでください');
    if (searcher && (!Object.hasOwn(MEMBERS, searcher) || !MEMBERS[searcher].web || MEMBERS[searcher].removed)) throw new Error('調査担当を選んでください');
    const id = db.createTask({ title, project, maker, checker, searcher });
    db.say(id, 'user', prompt, true, skill);
    flow.pump();
    return json({ id });
  }
  if (req.method === 'GET' && p === '/api/bots') return json(db.listBots());
  if (req.method === 'POST' && p === '/api/bots') return json({ id: bots.create(await body(req, 400_000)) });
  const bm = p.match(/^\/api\/bots\/(\d+)(?:\/(\w+))?$/);
  if (bm) {
    const id = Number(bm[1]), act = bm[2], bot = db.getBot(id);
    if (!bot) return json({ error: '見つかりません' }, 404);
    if (req.method === 'GET' && !act) return json({ bot, drawing: bots.isDrawing(id), messages: db.showBotMessages(id), jobs: jobs.view(id), proposals: db.listProposals(id), rules: db.roomRules('b' + id), publish: true, files: MAX_MB });
    if (req.method === 'GET' && act === 'icon' && bot.has_icon) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000' });
      return res.end(db.getBotIcon(id));
    }
    if (req.method === 'GET' && act === 'file') { // 画像だけを表示し、ほかは保存にする
      const f = db.getFile(Number(url.searchParams.get('id')), id);
      if (!f?.data) return json({ error: '見つかりません' }, 404);
      const show = f.kind === 'image' && !url.searchParams.has('save');
      res.writeHead(200, { 'content-type': f.kind === 'image' ? f.mime : 'application/octet-stream', 'cache-control': 'private, max-age=86400',
        ...(!show && { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}` }) });
      return res.end(f.data);
    }
    if (req.method === 'GET' && act === 'runs') {
      const job = db.getJob(Number(url.searchParams.get('job')));
      return json(job?.bot_id === id ? db.listRuns(job.id) : []);
    }
    if (req.method !== 'POST') return json({ error: '見つかりません' }, 404);
    const b = act === 'message' ? await body(req, MAX_MB * 1_400_000 + 200_000, TOO_BIG) : await body(req, 400_000);
    if (!act) { jobs.checkBotAi(id, b.ai); bots.edit(id, b); }
    else if (act === 'message') { const skill = skills.pick(b.skill), files = await bots.checkFiles(id, b.files), t = words(b, skill, files); if (t.length > 20_000) throw new Error('文章が長すぎます'); bots.message(id, t, skill, files); }
    else if (act === 'dropfile') db.dropFile(Number(b.id) || 0, id);
    else if (act === 'skill') return await makeDraft('bot', id);
    else if (act === 'seen') db.markSeen(id, Number(b.id) || 0);
    else if (act === 'job') jobs.save(id, b, local);
    else if (act === 'jobact') jobs.act(id, b, local);
    else if (act === 'propose') await tools.decide(id, Number(b.id), b.action, { how: b.how, at: b.at });
    else if (act === 'stop') bots.stop(id);
    else if (act === 'retry') bots.retry(id);
    else if (act === 'remove') { jobs.stopBot(id); bots.remove(id); }
    else return json({ error: '見つかりません' }, 404);
    return json({ ok: true });
  }
  const m = p.match(/^\/api\/tasks\/(\d+)(?:\/(\w+))?$/);
  const task = m && db.getTask(Number(m[1]));
  if (!task) return json({ error: '見つかりません' }, 404);
  const act = m[2];
  if (req.method === 'GET' && !act) return json({ task, searching: flow.isSearching(task.id), messages: db.showMessages(task.id), rules: db.roomRules('t' + task.id) });
  if (req.method === 'GET' && act === 'diff') {
    if (!task.worktree || task.status === 'done') return json({ stat: '', diff: '' });
    return json({ stat: await work.diffStat(task), diff: await work.diff(task) });
  }
  if (req.method === 'POST') {
    const b = await body(req);
    if (act === 'message') { const skill = skills.pick(b.skill); flow.message(task.id, words(b, skill), skill); }
    else if (act === 'skill') return await makeDraft('task', task.id);
    else if (act === 'approve') await flow.approve(task.id);
    else if (act === 'undo') await flow.undo(task.id);
    else if (act === 'stop') flow.stop(task.id);
    else if (act === 'retry') flow.retry(task.id);
    else return json({ error: '見つかりません' }, 404);
    return json({ ok: true });
  }
  json({ error: '見つかりません' }, 404);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'");
  res.setHeader('x-content-type-options', 'nosniff');
  const who = await check(req.headers).catch(() => 'no');
  if (who === 'pending' && req.method === 'GET' && !req.url.startsWith('/api/')) {
    res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', refresh: '4' });
    return res.end(WAIT);
  }
  if (who !== 'local' && who !== 'ok') { res.writeHead(403); return res.end('Forbidden'); }
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      const doing = req.method === 'POST' && url.pathname !== '/api/update';
      if (doing) posts++;
      try { return await api(req, res, url, who === 'local'); } finally { if (doing) posts--; }
    }
    const f = req.method === 'GET' && FILES[url.pathname];
    if (!f) { res.writeHead(404); return res.end('Not found'); }
    const content = readFileSync(path.join(PUB, f[0]));
    res.writeHead(200, { 'content-type': f[1].startsWith('image/') ? f[1] : `${f[1]}; charset=utf-8`, 'cache-control': 'no-cache' });
    res.end(content);
  } catch (e) {
    if (res.headersSent) return res.end();
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.requestTimeout = 60 * 60_000; // 大きなファイルを、遅い回線のスマホからも送れるようにする
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => process.exit(0));
process.on('exit', term.closeAll);
process.title = 'Kagero';
if (!TRIAL) git.ensurePractice();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Kagero: http://localhost:${PORT}`);
  if (TRIAL) return;
  flow.recover();
  bots.recover();
  jobs.start();
  startup.follow().catch((e) => console.error(e.message));
  flow.firstLimits().catch((e) => console.error(e.message));
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `すでに起動しています: http://localhost:${PORT}` : e.message);
  process.exit(1);
});
