// 会話とタスクの保存（SQLite、ファイル1つ）
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const ROOT = import.meta.dirname;
export const DATA = process.env.ROOM_DATA || path.join(ROOT, 'data');
mkdirSync(DATA, { recursive: true });

const db = new DatabaseSync(path.join(DATA, 'room.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    project TEXT NOT NULL,
    flow TEXT NOT NULL,
    status TEXT NOT NULL,
    base_branch TEXT, base_commit TEXT, branch TEXT, worktree TEXT,
    session TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  -- pending = 1 は「まだClaudeに渡していない指示・指摘」
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    who TEXT NOT NULL,
    text TEXT NOT NULL,
    pending INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  -- fresh = 新しく読んだ量、cached = 使い回せた量、output = 書いた量
  CREATE TABLE IF NOT EXISTS usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    who TEXT NOT NULL,
    fresh INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, role TEXT NOT NULL, ai TEXT NOT NULL,
    icon BLOB, status TEXT NOT NULL DEFAULT 'idle',
    removed INTEGER NOT NULL DEFAULT 0, -- 1 = 一覧から外した（会話は残す）
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  -- Botのスケジュール。days は日曜から土曜まで7文字で、'1' の曜日に動く
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id),
    time TEXT NOT NULL, days TEXT NOT NULL, prompt TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, next_at INTEGER NOT NULL
  );
  -- コマンドを動かした記録
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL, status TEXT NOT NULL, code INTEGER,
    output TEXT NOT NULL DEFAULT '', comment TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL, ended_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS runs_job ON runs(job_id, id);
  -- フォルダごとのまとまり。notes = タスクとBotのAIに毎回伝えること。removed = 1 は一覧から消したもの
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
    removed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  -- スマホなど、つなごうとした端末。allowed = 1 の端末だけが開ける
  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, os TEXT NOT NULL,
    allowed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  -- 画面から増やしたメンバー
  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, base TEXT NOT NULL, model TEXT NOT NULL,
    can_check INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS bot_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id),
    who TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bot_messages_bot ON bot_messages(bot_id, id);
  CREATE TABLE IF NOT EXISTS bot_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id),
    who TEXT NOT NULL,
    fresh INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS usage_time ON usage(created_at);
  -- 契約プランの上限に対する使用率（各社から届いた最新の値）
  CREATE TABLE IF NOT EXISTS limits (
    who TEXT NOT NULL, minutes INTEGER NOT NULL,
    percent REAL NOT NULL, resets_at INTEGER, checked_at INTEGER NOT NULL,
    PRIMARY KEY (who, minutes)
  );
  CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, id);
  -- 外部ツール(MCP)。secret は、このPCでしか戻せない形にしたパスワード。removed = 1 は切断したもの（secretは消す）
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS tools (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, login TEXT NOT NULL,
    secret TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  -- Botが外部ツールで変えようとした内容。本人がOKを押すまで実行しない。tool_id が 0 のものは、Bot自身の設定の変更（self.js）
  CREATE TABLE IF NOT EXISTS proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL, message_id INTEGER NOT NULL, tool_id INTEGER NOT NULL,
    action TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting',
    result TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT ''
  );
  -- スキル（手順書）。removed = 1 は一覧から消したもの
  CREATE TABLE IF NOT EXISTS skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, hint TEXT NOT NULL DEFAULT '', body TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  -- 次からも守ること。room = 提案が出た部屋（'b番号' か 't番号'）、message_id = その返事。
  -- status: waiting = 確認待ち / saved = 覚えた（project_id か bot_id で効く） / cancelled / removed
  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL, message_id INTEGER NOT NULL, text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting', project_id INTEGER, bot_id INTEGER, created_at INTEGER NOT NULL
  );
  -- Botとの会話に付けたファイル。kind = image / pdf / text（textは、取り出した文字をAIに渡す）。Botが作った画像は、text に絵の説明を入れる。removed = 1 は中身を消したもの
  CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL, message_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL,
    size INTEGER NOT NULL, cut INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', data BLOB, removed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS files_bot ON files(bot_id, message_id);
  CREATE INDEX IF NOT EXISTS rules_room ON rules(room, id);
  CREATE INDEX IF NOT EXISTS proposals_bot ON proposals(bot_id, message_id);
`);

// 以前の版のデータに、担当の列を足す
const cols = new Set(db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name));
if (!cols.has('maker')) db.exec("ALTER TABLE tasks ADD COLUMN maker TEXT NOT NULL DEFAULT 'claude'");
if (!cols.has('checker')) {
  db.exec("ALTER TABLE tasks ADD COLUMN checker TEXT NOT NULL DEFAULT ''");
  db.exec("UPDATE tasks SET checker = 'codex' WHERE flow = 'review'");
}
// undo: 1 = 取り込みを元に戻せる、2 = 戻した
if (!cols.has('undo')) db.exec('ALTER TABLE tasks ADD COLUMN undo INTEGER NOT NULL DEFAULT 0');
if (cols.has('claude_session')) db.exec('ALTER TABLE tasks RENAME COLUMN claude_session TO session');

// seen_id = 本人が読んだところ。以前の会話は読んだものとする
if (!db.prepare('PRAGMA table_info(bots)').all().some((c) => c.name === 'seen_id')) {
  db.exec('ALTER TABLE bots ADD COLUMN seen_id INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE bots SET seen_id = COALESCE((SELECT MAX(id) FROM bot_messages WHERE bot_id = bots.id), 0)');
}

// スケジュールに「いつ」の種類とコマンドを足す。以前の time / days は sched（JSON）へ移す
if (!db.prepare('PRAGMA table_info(jobs)').all().some((c) => c.name === 'sched')) {
  db.exec(`BEGIN;
    ALTER TABLE jobs ADD COLUMN sched TEXT NOT NULL DEFAULT '';
    ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'ask';
    ALTER TABLE jobs ADD COLUMN title TEXT NOT NULL DEFAULT '';
    ALTER TABLE jobs ADD COLUMN command TEXT NOT NULL DEFAULT '';
    ALTER TABLE jobs ADD COLUMN cwd TEXT NOT NULL DEFAULT '';
    ALTER TABLE jobs ADD COLUMN minutes INTEGER NOT NULL DEFAULT 30;
    ALTER TABLE jobs ADD COLUMN read TEXT NOT NULL DEFAULT 'never';
    ALTER TABLE jobs ADD COLUMN notify TEXT NOT NULL DEFAULT 'always';
    ALTER TABLE jobs ADD COLUMN alerted_at INTEGER;
    UPDATE jobs SET sched = json_object('type', 'week', 'time', time, 'days', days);
    COMMIT;`);
}

if (!db.prepare('PRAGMA table_info(bots)').all().some((c) => c.name === 'project_id')) db.exec('ALTER TABLE bots ADD COLUMN project_id INTEGER');
if (!db.prepare('PRAGMA table_info(bots)').all().some((c) => c.name === 'tools')) db.exec("ALTER TABLE bots ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'");
// 発言には、送ったときの手順の控え（JSON）を残す。スケジュールは番号で持ち、動くときの最新の手順を使う
for (const [table, col] of [['tasks', "searcher TEXT NOT NULL DEFAULT ''"], ['messages', 'part TEXT'], ['bots', 'search INTEGER NOT NULL DEFAULT 0'], ['messages', 'skill TEXT'], ['bot_messages', 'skill TEXT'], ['bot_messages', 'pages TEXT'], ['jobs', 'skill_id INTEGER'], ['bots', 'records INTEGER NOT NULL DEFAULT 0'], ['bots', "auto TEXT NOT NULL DEFAULT ''"], ['bots', 'pictures INTEGER NOT NULL DEFAULT 0']]) { // searcher = 調査担当。part = 調査結果の発言（どの発言までを調べたか）。search = 1 のBotは、Webを検索できる。records = 1 のBotは、Kageroの記録を見られる。auto = 自動投稿の設定（JSON。空ならオフ）。pictures は、ComfyUIを外部ツールに移す前の設定（movePictures で移し、今は使わない）
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
}
// 以前からあるタスクを、フォルダごとのプロジェクトにまとめる
const projectName = (p) => (p === path.join(DATA, 'practice') ? '練習用' : path.basename(p) || p);
for (const { project } of db.prepare('SELECT DISTINCT project FROM tasks WHERE project COLLATE NOCASE NOT IN (SELECT path FROM projects)').all()) {
  db.prepare('INSERT OR IGNORE INTO projects (path, name, created_at) VALUES (?, ?, ?)').run(project, projectName(project), Date.now());
}

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const changed = (taskId) => { for (const fn of listeners) fn(taskId); };

export const listTasks = () => db.prepare(`
  SELECT t.*, p.id AS project_id, COALESCE(p.name, '') AS project_name, (SELECT text FROM messages m WHERE m.task_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_text,
              (SELECT who FROM messages m WHERE m.task_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_who
  FROM tasks t LEFT JOIN projects p ON p.path = t.project AND p.removed = 0 ORDER BY t.updated_at DESC, t.id DESC`).all();
export function getTask(id) {
  const t = db.prepare(`SELECT t.*, p.id AS project_id, COALESCE(p.name, '') AS project_name, COALESCE(p.notes, '') AS notes
    FROM tasks t LEFT JOIN projects p ON p.path = t.project AND p.removed = 0 WHERE t.id = ?`).get(id);
  return t && { ...t, notes: withRules(t.notes, { project_id: t.project_id }) };
}
// skill = 使ったスキルの名前。steps は、AIに渡すための手順の控え（画面には渡さない）
const said = (r) => { const s = r.skill ? JSON.parse(r.skill) : null; return { ...r, skill: s?.name ?? null, steps: s, ...(r.pages && { pages: JSON.parse(r.pages) }) }; };
// 読んだページの本文も、画面には渡さない
const shown = ({ steps, pages, ...m }) => ({ ...m, ...(pages?.length && { pages: pages.map(({ url, title, error }) => ({ url, title, error })) }) });
export const getMessages = (id) =>
  db.prepare('SELECT id, who, text, skill, part, created_at FROM messages WHERE task_id = ? ORDER BY id').all(id).map(said);
export const showMessages = (id) => getMessages(id).map(shown);

export function createTask({ title, project, maker, checker = '', searcher = '' }) {
  const now = Date.now();
  addProject(project);
  const r = db.prepare(`INSERT INTO tasks (title, project, flow, maker, checker, searcher, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`).run(title, project, checker ? 'review' : 'solo', maker, checker, searcher, now, now);
  return Number(r.lastInsertRowid);
}

const FIELDS = new Set(['undo', 'status', 'base_branch', 'base_commit', 'branch', 'worktree', 'session']);
export function updateTask(id, fields) {
  const keys = Object.keys(fields).filter((k) => FIELDS.has(k));
  db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), Date.now(), id);
  changed(id);
}

export function say(id, who, text, pending = false, skill = null, part = null) {
  const r = db.prepare('INSERT INTO messages (task_id, who, text, pending, skill, part, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, who, text, pending ? 1 : 0, skill && JSON.stringify(skill), part, Date.now());
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  changed(id);
  return Number(r.lastInsertRowid);
}
export function addUsage(id, who, u) {
  db.prepare('INSERT INTO usage (task_id, who, fresh, cached, output, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, who, u.fresh, u.cached, u.output, Date.now());
}
export function setLimits(who, rows) {
  if (!rows.length) return;
  db.prepare('DELETE FROM limits WHERE who = ?').run(who);
  const st = db.prepare('INSERT INTO limits VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) st.run(who, r.minutes, r.percent, r.resetsAt ?? null, Date.now());
  changed(0);
}
export function usageSummary() {
  const today = new Date().setHours(0, 0, 0, 0);
  const since = (t) => db.prepare(`SELECT who, SUM(fresh) AS fresh, SUM(cached) AS cached, SUM(output) AS output
    FROM (SELECT who, fresh, cached, output, created_at FROM usage
      UNION ALL SELECT who, fresh, cached, output, created_at FROM bot_usage) WHERE created_at >= ? GROUP BY who ORDER BY who`).all(t);
  return {
    limits: db.prepare('SELECT * FROM limits ORDER BY who, minutes').all(),
    today: since(today),
    week: since(today - 6 * 86_400_000),
    tasks: db.prepare(`SELECT t.id, t.title, SUM(u.fresh + u.cached + u.output) AS total,
        GROUP_CONCAT(DISTINCT u.who) AS who
      FROM usage u JOIN tasks t ON t.id = u.task_id GROUP BY t.id ORDER BY total DESC LIMIT 20`).all(),
    bots: db.prepare(`SELECT b.id, b.name AS title, SUM(u.fresh + u.cached + u.output) AS total, GROUP_CONCAT(DISTINCT u.who) AS who
      FROM bot_usage u JOIN bots b ON b.id = u.bot_id GROUP BY b.id ORDER BY total DESC`).all(),
  };
}
export const pendingMessages = (id) =>
  db.prepare('SELECT id, who, text, skill, part FROM messages WHERE task_id = ? AND pending = 1 ORDER BY id').all(id).map(said);
export function markDelivered(rows) {
  const st = db.prepare('UPDATE messages SET pending = 0 WHERE id = ?');
  for (const r of rows) st.run(r.id);
}
export const tasksWithStatus = (...s) =>
  db.prepare(`SELECT * FROM tasks WHERE status IN (${s.map(() => '?').join(',')}) ORDER BY id`).all(...s);

// ---- プロジェクト ----
export const listProjects = () => db.prepare('SELECT id, path, name, notes FROM projects WHERE removed = 0 ORDER BY name COLLATE NOCASE, id').all();
export const getProject = (id) => db.prepare('SELECT id, path, name, notes FROM projects WHERE id = ? AND removed = 0').get(id);
// 一覧から消したものを足すと、前の設定のまま戻る
export function addProject(dir) {
  const r = db.prepare(`INSERT INTO projects (path, name, created_at) VALUES (?, ?, ?)
    ON CONFLICT (path) DO UPDATE SET removed = 0 RETURNING id`).get(dir, projectName(dir), Date.now());
  changed(0);
  return r.id;
}
export function updateProject(id, { name, notes }) {
  db.prepare('UPDATE projects SET name = ?, notes = ? WHERE id = ?').run(name, notes, id);
  changed(0);
}
export function removeProject(id) {
  db.prepare('UPDATE projects SET removed = 1 WHERE id = ?').run(id);
  changed(0);
}

// ---- 端末 ----
export const listDevices = () => db.prepare('SELECT * FROM devices ORDER BY allowed, created_at DESC').all();
export const getDevice = (id) => db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
export function addDevice({ id, name, os }) {
  const r = db.prepare('INSERT OR IGNORE INTO devices (id, name, os, created_at) VALUES (?, ?, ?, ?)').run(id, name, os, Date.now());
  if (r.changes) changed(0);
}
export function allowDevice(id, allowed) {
  if (!db.prepare('UPDATE devices SET allowed = ? WHERE id = ?').run(allowed ? 1 : 0, id).changes) throw new Error('端末が見つかりません');
  changed(0);
}

// ---- 増やしたメンバー（idは 'm' + 番号）----
export const listMembers = () => db.prepare("SELECT 'm' || id AS id, name, base, model, can_check, removed FROM members ORDER BY members.id").all();
export function addMember({ name, base, model, can_check }) {
  const r = db.prepare('INSERT INTO members (name, base, model, can_check) VALUES (?, ?, ?, ?)').run(name, base, model, can_check);
  changed(0);
  return 'm' + r.lastInsertRowid;
}
export function removeMember(id) {
  db.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(Number(id.slice(1)));
  changed(0);
}

// ---- Bot ----
const BOT = `b.id, b.name, b.role, b.ai, (SELECT id FROM projects WHERE id = b.project_id AND removed = 0) AS project_id, b.tools, b.records, b.search, b.auto, b.status, b.created_at, b.updated_at, b.icon IS NOT NULL AS has_icon, length(b.icon) || '-' || substr(hex(substr(b.icon, -24, 12)), 1, 24) AS icon_key`;
export const listBots = () => db.prepare(`
  SELECT ${BOT}, (SELECT COUNT(*) FROM proposals WHERE bot_id = b.id AND status = 'waiting') AS waiting, EXISTS (SELECT 1 FROM bot_messages u WHERE u.bot_id = b.id AND u.id > b.seen_id
      AND (u.who IN ('bot', 'run', 'propose') OR (u.who = 'system' AND b.status = 'failed'))) AS unread,
    m.text AS last_text, m.who AS last_who, COALESCE(m.created_at, b.created_at) AS last_at
  FROM bots b LEFT JOIN bot_messages m ON m.id = (SELECT MAX(id) FROM bot_messages WHERE bot_id = b.id)
  WHERE b.removed = 0 ORDER BY last_at DESC, b.id DESC`).all();
export const getBot = (id) => db.prepare(`SELECT ${BOT} FROM bots b WHERE b.id = ? AND b.removed = 0`).get(id);
export const getBotIcon = (id) => db.prepare('SELECT icon FROM bots WHERE id = ?').get(id)?.icon;
export function getBotMessages(id) {
  const files = Map.groupBy(db.prepare("SELECT id, message_id, name, kind, size, cut, removed, data IS NOT NULL AS kept, CASE WHEN kind = 'image' THEN text ELSE '' END AS made FROM files WHERE bot_id = ? ORDER BY id").all(id), (f) => f.message_id);
  return db.prepare('SELECT id, who, text, skill, pages, created_at FROM bot_messages WHERE bot_id = ? ORDER BY id').all(id)
    .map((m) => ({ ...said(m), ...(files.has(m.id) && { files: files.get(m.id) }) }));
}
// 付けたファイルの中身。会話の一覧には、名前と大きさだけを入れる
export const getFile = (id, botId) => db.prepare('SELECT * FROM files WHERE id = ? AND bot_id = ? AND removed = 0').get(id, botId);
export function dropFile(id, botId) {
  db.prepare("UPDATE files SET removed = 1, data = NULL, text = '' WHERE id = ? AND bot_id = ?").run(id, botId);
  changed(0);
}
export const showBotMessages = (id) => getBotMessages(id).map(shown);
export function createBot({ name, role, ai, icon, project_id = null, tools = '[]', records = 0, search = 0, auto = '' }) {
  const now = Date.now();
  const r = db.prepare('INSERT INTO bots (name, role, ai, icon, project_id, tools, records, search, auto, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(name, role, ai, icon, project_id, tools, records, search, auto, now, now);
  changed(0);
  return Number(r.lastInsertRowid);
}
const BOT_FIELDS = new Set(['name', 'role', 'ai', 'icon', 'status', 'removed', 'project_id', 'tools', 'records', 'search', 'auto']);
export function updateBot(id, fields) {
  const keys = Object.keys(fields).filter((k) => BOT_FIELDS.has(k));
  db.prepare(`UPDATE bots SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), Date.now(), id);
  changed(0);
}
const putFile = (id, messageId, f) => db.prepare('INSERT INTO files (bot_id, message_id, name, kind, mime, size, cut, text, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, messageId, f.name, f.kind, f.mime, f.size, f.cut || 0, f.text, f.data);
// 確認欄に付ける画像（1つだけ。作り直したら置き換える）
export function addFile(id, messageId, f) { db.prepare('DELETE FROM files WHERE bot_id = ? AND message_id = ?').run(id, messageId); putFile(id, messageId, f); changed(0); }
export const imageOf = (id, messageId) => db.prepare("SELECT * FROM files WHERE bot_id = ? AND message_id = ? AND kind = 'image' AND removed = 0").get(id, messageId);
export function botSay(id, who, text, skill = null, files = []) {
  db.exec('BEGIN'); let r;
  try {
    r = Number(db.prepare('INSERT INTO bot_messages (bot_id, who, text, skill, created_at) VALUES (?, ?, ?, ?, ?)').run(id, who, text, skill && JSON.stringify(skill), Date.now()).lastInsertRowid);
    for (const f of files) putFile(id, r, f);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  changed(0);
  return r;
}
// 会話を探す。scope = プロジェクトの番号（nullなら全部）、self = 探しているBot（いつも含める）
export function searchTalk({ words, from, to, scope, self }) {
  const like = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`), hit = words.map(() => " AND m.text LIKE ? ESCAPE '\\'").join('');
  const span = `m.who <> 'system'${hit} AND m.created_at >= ? AND m.created_at < ?`, tail = [...like, from ?? 0, to ?? Number.MAX_SAFE_INTEGER];
  return db.prepare(`SELECT * FROM (
      SELECT 'b' || b.id AS room, b.name AS title, m.id, m.who, m.text, m.created_at FROM bot_messages m
        JOIN bots b ON b.id = m.bot_id AND b.removed = 0 WHERE (? IS NULL OR b.project_id = ? OR b.id = ?) AND ${span}
      UNION ALL SELECT 't' || t.id, t.title, m.id, m.who, m.text, m.created_at FROM messages m JOIN tasks t ON t.id = m.task_id
        LEFT JOIN projects p ON p.path = t.project AND p.removed = 0 WHERE (? IS NULL OR p.id = ?) AND ${span}
    ) ORDER BY created_at DESC LIMIT 60`).all(scope, scope, self, ...tail, scope, scope, ...tail);
}
// 貼られたURLを読んだ結果。同じ発言への再試行では、読めたページを読み直さない
export function setPages(messageId, pages) {
  db.prepare('UPDATE bot_messages SET pages = ? WHERE id = ?').run(JSON.stringify(pages), messageId);
  changed(0);
}
// ---- 覚えたこと ----
export const listRules = () => db.prepare("SELECT id, text, project_id, bot_id FROM rules WHERE status = 'saved' ORDER BY id").all();
export const savedRules = ({ project_id = null, bot_id = null }) =>
  db.prepare("SELECT id, text FROM rules WHERE status = 'saved' AND (project_id = ? OR bot_id = ?) ORDER BY id").all(project_id, bot_id);
export const roomRules = (room) => db.prepare('SELECT id, message_id, text, status, project_id, bot_id FROM rules WHERE room = ? ORDER BY id').all(room);
export const getRule = (id) => db.prepare('SELECT * FROM rules WHERE id = ?').get(id);
// 手で書いた指示の後ろに、覚えたことを足す
export const withRules = (notes, where) => [notes, ...savedRules(where).map((r) => `- ${r.text}`)].filter(Boolean).join('\n');
export function proposeRule(room, messageId, text) {
  db.prepare('INSERT INTO rules (room, message_id, text, created_at) VALUES (?, ?, ?, ?)').run(room, messageId, text, Date.now());
  changed(0);
}
// from の状態のときだけ動かす（二重に押しても1回）
export function moveRule(id, from, fields) {
  const keys = Object.keys(fields).filter((k) => ['status', 'text', 'project_id', 'bot_id'].includes(k));
  const r = db.prepare(`UPDATE rules SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND status = ?`).run(...keys.map((k) => fields[k]), id, from);
  if (r.changes) changed(0);
  return r.changes > 0;
}
// ---- スキル ----
export const listSkills = () => db.prepare('SELECT id, name, hint, body, updated_at FROM skills WHERE removed = 0 ORDER BY name COLLATE NOCASE, id').all();
export const getSkill = (id) => db.prepare('SELECT id, name, hint, body FROM skills WHERE id = ? AND removed = 0').get(id);
export function addSkill({ name, hint, body }) {
  const now = Date.now(), r = db.prepare('INSERT INTO skills (name, hint, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(name, hint, body, now, now);
  changed(0);
  return Number(r.lastInsertRowid);
}
export function updateSkill(id, fields) {
  const keys = Object.keys(fields).filter((k) => ['name', 'hint', 'body', 'removed'].includes(k));
  db.prepare(`UPDATE skills SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k]), Date.now(), id);
  changed(0);
}
// ---- 外部ツール ----
// 画面に渡す分。パスワードは含めない
export const listTools = () => db.prepare('SELECT id, kind, name, url, login, created_at FROM tools WHERE removed = 0 ORDER BY id').all();
export const getTool = (id) => db.prepare('SELECT * FROM tools WHERE id = ? AND removed = 0').get(id);
export function addTool({ kind, name, url, login, secret }) {
  const r = db.prepare('INSERT INTO tools (kind, name, url, login, secret, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(kind, name, url, login, secret, Date.now());
  changed(0);
  return Number(r.lastInsertRowid);
}
// 「画像を作る」がオンだったBotで、外部ツールのComfyUIを選んだことにする
export function movePictures(toolId) {
  for (const b of db.prepare('SELECT id, tools FROM bots WHERE pictures = 1').all()) {
    db.prepare('UPDATE bots SET tools = ?, pictures = 0 WHERE id = ?').run(JSON.stringify([...new Set([...JSON.parse(b.tools), toolId])]), b.id);
  }
}
export function removeTool(id) {
  db.prepare("UPDATE tools SET removed = 1, secret = '' WHERE id = ?").run(id);
  db.prepare("UPDATE proposals SET status = 'cancelled' WHERE tool_id = ? AND status IN ('waiting', 'failed', 'auto')").run(id);
  changed(0);
}
// status: waiting = 確認待ち / auto = 自動投稿の準備中 / running / done / failed / cancelled
export function propose(botId, { tool_id, action, args }, text, status = 'waiting') {
  const m = db.prepare("INSERT INTO bot_messages (bot_id, who, text, created_at) VALUES (?, 'propose', ?, ?)").run(botId, text, Date.now());
  const r = db.prepare('INSERT INTO proposals (bot_id, message_id, tool_id, action, args, status) VALUES (?, ?, ?, ?, ?, ?)').run(botId, Number(m.lastInsertRowid), tool_id, action, JSON.stringify(args), status);
  changed(0);
  return Number(r.lastInsertRowid);
}
export const getProposal = (id) => db.prepare('SELECT * FROM proposals WHERE id = ?').get(id);
export const listProposals = (botId) => db.prepare(`SELECT p.*, COALESCE(t.name, 'Kagero') AS tool, COALESCE(t.kind, 'self') AS kind, COALESCE(t.login, '') AS login, COALESCE(t.url, '') AS url, COALESCE(t.removed, 0) AS removed FROM proposals p LEFT JOIN tools t ON t.id = p.tool_id WHERE p.bot_id = ? ORDER BY p.id`).all(botId)
  .map((p) => ({ ...p, args: JSON.parse(p.args) }));
// from の状態のときだけ動かす（二重に押しても、実行は1回）
export function moveProposal(id, from, to, result = '', link = '', args = null) {
  const r = db.prepare(`UPDATE proposals SET status = ?, result = ?, link = ?, args = COALESCE(?, args) WHERE id = ? AND status IN (${from.map(() => '?').join(',')})`).run(to, result, link, args && JSON.stringify(args), id, ...from);
  if (r.changes) changed(0);
  return r.changes > 0;
}
// その日に自動で公開した（公開しようとした）数
export const autoCount = (botId, day) => db.prepare("SELECT COUNT(*) AS n FROM proposals WHERE bot_id = ? AND status IN ('running', 'done', 'failed') AND json_extract(args, '$.auto') = ?").get(botId, day).n;
export const lostAuto = () => db.prepare("SELECT id, bot_id, args FROM proposals WHERE status = 'auto'").all();
export const lostProposals = () => db.prepare("SELECT p.id, COALESCE(t.kind, 'self') AS kind FROM proposals p LEFT JOIN tools t ON t.id = p.tool_id WHERE p.status = 'running'").all();

export function markSeen(id, messageId) {
  const r = db.prepare('UPDATE bots SET seen_id = ? WHERE id = ? AND seen_id < ?').run(messageId, id, messageId);
  if (r.changes) changed(0);
}

// ---- スケジュール ----
const JOB = `SELECT j.*, r.status AS last_status, r.started_at AS last_run FROM jobs j
  LEFT JOIN runs r ON r.id = (SELECT MAX(id) FROM runs WHERE job_id = j.id)`;
export const listJobs = (botId) => db.prepare(`${JOB} WHERE j.bot_id = ? ORDER BY j.id`).all(botId);
// 全部のBotの分（ホームとプロジェクトの画面用。コマンドの中身は渡さない）
export const allJobs = () => db.prepare(`SELECT j.id, j.bot_id, j.kind, j.sched, j.enabled, j.next_at, j.title, j.skill_id, substr(j.prompt, 1, 200) AS prompt,
    b.name AS bot, r.status AS last_status, r.started_at AS last_run
  FROM jobs j JOIN bots b ON b.id = j.bot_id AND b.removed = 0
  LEFT JOIN runs r ON r.id = (SELECT MAX(id) FROM runs WHERE job_id = j.id) ORDER BY j.next_at, j.id`).all();
export const getJob = (id) => db.prepare(`${JOB} WHERE j.id = ?`).get(id);
export const dueJobs = (now) => db.prepare(`SELECT j.* FROM jobs j JOIN bots b ON b.id = j.bot_id
  WHERE j.enabled = 1 AND b.removed = 0 AND j.next_at <= ? ORDER BY j.next_at, j.id`).all(now);
const JOB_FIELDS = ['sched', 'kind', 'title', 'command', 'cwd', 'minutes', 'read', 'notify', 'prompt', 'next_at', 'enabled', 'alerted_at', 'skill_id'];
export function addJob(botId, j) {
  const keys = Object.keys(j).filter((k) => JOB_FIELDS.includes(k));
  db.prepare(`INSERT INTO jobs (bot_id, time, days, ${keys.join(', ')}) VALUES (?, '', '', ${keys.map(() => '?').join(', ')})`).run(botId, ...keys.map((k) => j[k]));
  changed(0);
}
export function updateJob(id, fields) {
  const keys = Object.keys(fields).filter((k) => JOB_FIELDS.includes(k));
  db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  changed(0);
}
export function deleteJob(id) {
  db.prepare('DELETE FROM runs WHERE job_id = ?').run(id);
  db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  changed(0);
}
export const touch = () => changed(0);

// ---- コマンドを動かした記録（タスクごとに新しい50件を残す）----
export function startRun(jobId) {
  const r = db.prepare("INSERT INTO runs (job_id, status, started_at) VALUES (?, 'running', ?)").run(jobId, Date.now());
  db.prepare('DELETE FROM runs WHERE job_id = ? AND id NOT IN (SELECT id FROM runs WHERE job_id = ? ORDER BY id DESC LIMIT 50)').run(jobId, jobId);
  changed(0);
  return Number(r.lastInsertRowid);
}
export function endRun(id, status, code, output, comment) {
  db.prepare('UPDATE runs SET status = ?, code = ?, output = ?, comment = ?, ended_at = ? WHERE id = ?').run(status, code, output.slice(-20_000), comment, Date.now(), id);
}
export const listRuns = (jobId) => db.prepare('SELECT * FROM runs WHERE job_id = ? ORDER BY id DESC LIMIT 20').all(jobId);
export const lostRuns = () => db.prepare("SELECT r.id, j.bot_id, j.title FROM runs r JOIN jobs j ON j.id = r.job_id WHERE r.status = 'running'").all();

export function addBotUsage(id, who, u) {
  db.prepare('INSERT INTO bot_usage (bot_id, who, fresh, cached, output, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, who, u.fresh, u.cached, u.output, Date.now());
}

// ---- 設定とバックアップ ----
export const getSetting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '';
export const setSetting = (key, value) => { db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value); };
export const copyTo = (file) => { db.prepare('VACUUM INTO ?').run(file); };
