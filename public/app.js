'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STATUS = { queued: '順番待ち', working: '作業中', reviewing: 'レビュー中', waiting: '確認待ち', merging: '取り込み中', done: '完了', failed: '停止（要対応）', stopped: '停止中' };
let members = [];
const member = (id) => members.find((m) => m.id === id);
const nameOf = (id) => (id === 'user' ? 'あなた' : member(id)?.name || id);
// AIの顔は各社のアイコン。ローカルLLMは、Gemma以外ならOllamaのもの。読み込めないときは文字にする
const logoOf = (m) => (!m ? '' : m.base !== 'gemma' || m.id === 'gemma' || /^gemma/i.test(m.model) ? m.base : 'ollama');
function memberFace(id) {
  const m = member(id), logo = id === 'user' ? '' : logoOf(m), letter = { user: 'あ', codex: 'X', gemma: 'g' }[id] || [...nameOf(id)][0];
  const f = el('div', 'face ' + (id === 'user' ? 'user' : m?.base || ''), logo ? null : letter);
  if (!logo) return f;
  const i = el('img'); i.alt = ''; i.src = `/icons/${logo}.svg`; f.classList.add('logo'); f.append(i);
  i.onerror = () => { f.classList.remove('logo'); f.textContent = letter; };
  return f;
}
const COLUMNS = [['進行中', ['queued', 'working', 'reviewing', 'merging', 'stopped']], ['あなたの確認待ち', ['waiting', 'failed']], ['完了', ['done']]];
const narrow = matchMedia('(max-width:760px)');

// current: タスクは数字、Botは 'b' + 番号
let bots = [], devices = { local: false, list: [] };
const at = (c) => (typeof c === 'string' ? '/bots/' + c.slice(1) : '/tasks/' + c);
const drafts = new Map(); // 部屋ごとの書きかけ
let tools = [], usage = null, limit = 0, tasks = [], projects = [], skills = [], rules = null, jobs = [], project = null, from = '', tab = 'home', current = null, detail = null, diffKey = '';

async function api(path, data, signal) {
  const r = await fetch('/api' + path, data ? { signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : undefined);
  const j = await r.json().catch(() => ({ error: '通信に失敗しました' }));
  if (!r.ok) throw new Error(j.error || '通信に失敗しました');
  return j;
}
let toastTimer;
function toast(m, bad = false) { $('toast').textContent = m; $('toast').className = bad ? 'bad' : ''; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000); }
async function act(button, fn) {
  if (button) button.disabled = true;
  try { await fn(); await refresh(); } catch (e) { toast(e.message, true); } finally { if (button) button.disabled = false; }
}
const folder = (p) => p.split(/[\\/]/).pop();

async function refresh() {
  [{ tasks, limit }, usage, bots, members, devices, projects, jobs, tools, skills, rules] = await Promise.all(['/tasks', '/usage', '/bots', '/members', '/devices', '/projects', '/jobs', '/tools', '/skills', '/rules'].map((p) => (p === '/skills' ? api(p).catch(() => []) : p === '/rules' ? api(p).catch(() => null) : api(p)))); // 更新した直後、再起動するまでの間も、ほかの画面は使えるように
  terms = devices.local ? await api('/terms') : [];
  drawUpdate(await api('/update').catch(() => null));
  if (!projects.some((p) => p.id === project)) project = null;
  if (typeof current === 'string' && !bots.some((b) => 'b' + b.id === current)) current = null;
  if (tab === 'home' && current == null && !narrow.matches && bots.length) setRoom('b' + bots[0].id);
  const id = current;
  const d = id == null ? null : await api(at(id));
  if (id !== current) return;
  detail = d;
  draw();
  loadPlace();
  // 開いて見えている部屋は、読んだことにする
  const last = d?.bot && d.messages.at(-1);
  if (last && tab === 'home' && !document.hidden && (!narrow.matches || document.body.classList.contains('open')) && bots.find((b) => b.id === d.bot.id)?.unread) {
    await api(at(id) + '/seen', { id: last.id });
  }
}
// 連続した変更通知をまとめて1回の読み込みにする
let loading = false, again = false;
async function sync() {
  if (loading) { again = true; return; }
  loading = true;
  try { do { again = false; await refresh(); } while (again); } catch { /* 再接続時に読み直す */ } finally { loading = false; }
}

function face(bot, cls = 'face') {
  if (!bot.has_icon) return el('span', cls, [...bot.name][0]);
  const i = el('img', cls); i.alt = ''; i.src = `/api/bots/${bot.id}/icon?v=${bot.icon_key}`; return i;
}
// 画面の切り替え。ホームはBotの部屋、プロジェクトは一覧かタスクの部屋を出す
let lastBot = null;
const inRoom = () => tab === 'home' || (tab === 'projects' && typeof current === 'number');
function setRoom(id) {
  if (id === current) return;
  drafts.set(current, $('text').value); $('text').value = drafts.get(id) || ''; $('text').placeholder = typeof id === 'string' ? 'メッセージを書く' : '指示を書く';
  current = id; detail = null; diffKey = ''; closeMenu(); drawPicked(); $('log').replaceChildren(); $('changes').open = false;
  if (typeof id === 'string') lastBot = id;
}
function goTab(t) {
  peek = false; tab = t; from = ''; document.body.classList.remove('open');
  if (t === 'home') setRoom(lastBot); else if (t === 'projects') setRoom(null);
  draw(); sync();
}
function openRoom(id) {
  const task = typeof id === 'number', next = task ? 'projects' : 'home';
  if (tab !== next) from = tab;
  peek = false; tab = next; setRoom(id);
  const p = task && tasks.find((t) => t.id === id)?.project_id;
  if (task && project && p !== project) project = p ?? null; // 左の一覧に、開いたタスクが出るようにする
  document.body.classList.add('open'); draw(); sync();
}
function badge(t) { return el('span', 'st ' + t.status, t.undo === 2 ? '戻した' : STATUS[t.status]); }

function draw() {
  for (const b of $('tabs').children) b.toggleAttribute('aria-current', b.dataset.tab === tab);
  const room = inRoom();
  $('chat').hidden = !room; $('projects').hidden = tab !== 'projects' || room; $('skills').hidden = tab !== 'skills'; $('usage').hidden = tab !== 'usage'; $('members').hidden = tab !== 'members'; $('settings').hidden = tab !== 'settings';
  const n = tasks.filter((t) => ['waiting', 'failed'].includes(t.status)).length;
  $('badge').hidden = !n; $('badge').textContent = n;

  const news = bots.filter((b) => b.unread).length;
  $('chatbadge').hidden = !news; $('chatbadge').textContent = news;
  for (const b of document.querySelectorAll('[data-pick]')) b.hidden = !devices.local;
  document.title = (news ? `(${news}) ` : '') + 'Kagero';

  drawSkills(); drawPicked();
  const turn = turns(), empty = tab === 'home' && !bots.length && !(narrow.matches && turn.length);
  $('turnbox').hidden = !turn.length; $('turn').replaceChildren(...turn);
  $('empty').hidden = !empty; $('botside').hidden = tab !== 'home' || (empty && narrow.matches); $('taskside').hidden = tab !== 'projects';
  $('tolist').lastElementChild.textContent = projects.find((p) => p.id === project)?.name ?? 'すべて';
  $('bots').replaceChildren(...bots.map((t) => {
    const b = el('button', 'botrow'), box = el('span'), top = el('span', 'top');
    top.append(el('b', '', t.name));
    if (t.status === 'thinking') top.append(el('span', 'st working', '考え中'));
    else if (t.status === 'failed') top.append(el('span', 'st failed', '停止'));
    else if (t.waiting) top.append(el('span', 'st waiting', '確認待ち'));
    else if (t.unread) top.append(el('span', 'st new', '新着'));
    box.append(top, el('span', 'last', t.last_text ? ({ user: 'あなた：', job: 'スケジュール：', run: 'コマンド ' }[t.last_who] || '') + t.last_text : 'まだ会話がありません'));
    const next = jobs.find((j) => j.bot_id === t.id && j.enabled); // 予定の早い順に並んでいる
    if (next) box.append(el('span', 'last next', `次は ${soon(next.next_at)}　${jobName(next)}`));
    b.append(face(t), box);
    b.toggleAttribute('aria-current', 'b' + t.id === current);
    b.onclick = () => openRoom('b' + t.id);
    return b;
  }), ...(bots.length ? [] : [el('p', 'none', 'まだありません')]));
  $('rooms').replaceChildren(...tasks.filter((t) => !project || t.project_id === project).map((t) => {
    const b = el('button'), top = el('span', 'top');
    top.append(el('b', '', t.title), badge(t));
    b.append(top, el('span', 'last', (t.last_who && t.last_who !== 'system' ? nameOf(t.last_who) + '：' : '') + (t.last_text || '')));
    b.toggleAttribute('aria-current', t.id === current);
    b.onclick = () => openRoom(t.id);
    return b;
  }));

  drawProjects();
  drawUsage();
  drawMembers();
  drawDevices();
  drawTools();
  drawRoom();
  drawSide();
}

// ---- ホームとプロジェクト ----
const projectOf = (t) => t.project_name || folder(t.project);
function line(title, note, right, onclick) {
  const b = el('button', 'line1'), box = el('span');
  box.append(el('b', '', title)); if (note) box.append(el('small', '', note));
  b.append(box); if (right) b.append(typeof right === 'string' ? el('span', 'st', right) : right);
  b.onclick = onclick; return b;
}
const lines = (id, list, none) => $(id).replaceChildren(...(list.length ? list : [el('p', 'none', none)]));
const BAD = ['bad', 'fail', 'timeout', 'lost'];
const taskLine = (t, note) => line(t.title, note, badge(t), () => openRoom(t.id));
const turns = () => { // 本人が動くまで進まないもの。Botの新着と停止は、すぐ下のBotsに印が出る
  const row = (title, note, st, onclick) => { const b = el('button'), top = el('span', 'top'); top.append(el('b', '', title), st); b.append(top, el('span', 'last', note)); b.onclick = onclick; return b; };
  return [...tasks.filter((t) => ['waiting', 'failed'].includes(t.status)).map((t) => row(t.title, projectOf(t), badge(t), () => openRoom(t.id))),
    ...jobs.filter((j) => j.enabled && !j.running && BAD.includes(j.last_status)).map((j) => row(jobName(j), `${j.bot}・${when(j.last_run)}`, el('span', 'st failed', RUN[j.last_status]), () => openRoom('b' + j.bot_id)))];
};
const soon = (t) => (new Date(t).toDateString() === new Date().toDateString() ? new Date(t).toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' }) : when(t));
function drawProjects() {
  const p = projects.find((x) => x.id === project);
  const chip = (text, on, fn) => { const b = el('button', 'chip', text); if (on != null) b.setAttribute('aria-pressed', on); b.onclick = fn; return b; };
  $('picks').replaceChildren(chip('すべて', !p, () => { project = null; draw(); }),
    ...projects.map((x) => chip(x.name, x === p, () => { project = x.id; draw(); })), chip('＋ 追加', null, () => openProject(null)));
  $('board').hidden = !!p; $('project1').hidden = $('pside').hidden = !p;
  if (!p) {
    $('board').replaceChildren(...COLUMNS.map(([name, keys]) => {
      const list = tasks.filter((t) => keys.includes(t.status)), col = el('div'), h = el('h2', '', name + ' ');
      h.append(el('span', '', list.length + (name === '進行中' && limit ? `（同時に${limit}件まで）` : ''))); col.append(h);
      for (const t of list) {
        const c = el('button', 'card'), meta = el('span', 'meta');
        meta.append(el('span', '', projectOf(t)), badge(t));
        c.append(el('b', '', t.title), meta); c.onclick = () => openRoom(t.id); col.append(c);
      }
      if (!list.length) col.append(el('p', 'none', 'ありません'));
      return col;
    }));
    return;
  }
  $('notes').replaceChildren(el('b', '', '指示'), el('span', p.notes ? '' : 'none', p.notes || '未設定です。押すと入力できます'));
  const kept = rulesOf({ project_id: p.id });
  $('prules').hidden = !rules;
  $('prules').replaceChildren(el('b', '', '覚えたこと'), el('span', kept.length ? '' : 'none', kept.map((r) => '・' + r.text).join('\n') || 'まだありません。会話で「次からは〜して」と頼むと、確認欄が出ます'));
  const mine = tasks.filter((t) => t.project_id === p.id), done = mine.filter((t) => t.status === 'done');
  lines('ptasks', mine.filter((t) => t.status !== 'done').map((t) => taskLine(t)), '進行中のタスクは、ありません');
  $('pdone').hidden = !done.length; $('pdone').firstElementChild.textContent = `完了 ${done.length}件`;
  $('pdone').lastElementChild.replaceChildren(...done.map((t) => taskLine(t)));
  lines('pbots', bots.filter((b) => b.project_id === p.id).map((b) => line(b.name,
    jobs.filter((j) => j.bot_id === b.id).map((j) => (j.enabled ? schedText(JSON.parse(j.sched)) : '一時停止中') + '　' + jobName(j)).join('\n') || 'スケジュールはありません',
    b.unread ? el('span', 'st new', '新着') : null, () => openRoom('b' + b.id))), 'まだありません');
  $('pfolder').textContent = 'フォルダ: ' + p.path;
}
let editingProject = null;
async function openProject(p) {
  try {
    editingProject = p; $('projecterr').textContent = '';
    $('projecttitle').textContent = p ? 'プロジェクトの設定' : 'プロジェクトを追加'; $('projectsave').textContent = p ? '保存' : '追加';
    $('pickfolder').hidden = !!p; $('projectfields').hidden = $('projectremove').hidden = !p;
    if (p) { $('pname').value = p.name; $('pnotes').value = p.notes; }
    else {
      const have = new Set(projects.map((x) => x.path.toLowerCase()));
      $('pfoldersel').replaceChildren(...(await api('/folders')).filter((f) => !have.has(f.path.toLowerCase())).map((f) => option(f.path, f.name)), option('', 'ほかのフォルダ…'));
      $('pfoldersel').selectedIndex = 0; $('pother').value = ''; $('pfoldersel').onchange();
    }
    $('projectdialog').showModal();
  } catch (e) { toast(e.message, true); }
}

const period = (m) => (m === 10080 ? '週' : m >= 1440 ? `${Math.round(m / 1440)}日` : `${Math.round(m / 60)}時間`);
const amount = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : n.toLocaleString('ja-JP'));
const when = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
// リセット時刻を過ぎた値は古いので、数字として見せない
const percent = (l) => (l.resets_at && l.resets_at < Date.now() ? null : l.percent);
function table(heads, rows) {
  const t = el('table'), h = el('tr');
  h.append(...heads.map((x) => el('th', '', x))); t.append(h);
  for (const r of rows) { const tr = el('tr'); tr.append(...r.map((x) => el('td', '', x))); t.append(tr); }
  return t;
}
function drawUsage() {
  if (!usage) return;
  const text = (l) => { const p = percent(l); return p == null ? '—' : p > 0 && p < 1 ? '1%未満' : `${Math.round(p)}%`; };
  const order = ['claude', 'codex', 'agy', 'grok'];
  const limits = usage.limits.toSorted((a, b) => order.indexOf(a.who) - order.indexOf(b.who));
  const missing = order.filter((w) => !limits.some((l) => l.who === w));
  const locals = members.filter((m) => m.local && !m.removed);
  $('meter').hidden = false;
  // 下の帯: AIごとに、アイコンと使用率。名前はマウスを乗せると出る
  const chip = (id, name, parts) => {
    const c = el('span', 'chip'), f = memberFace(id);
    c.title = `${name}: ${parts.map(([t]) => t).join('、')}`;
    f.setAttribute('aria-hidden', 'true'); c.append(f, el('span', 'sr', name), ...parts.map(([t, high]) => el('span', high ? 'high' : '', t))); return c;
  };
  $('meter').replaceChildren(el('span', '', '使用済み'), ...order.map((w) => {
    const own = limits.filter((l) => l.who === w);
    return chip(w, nameOf(w), own.length ? own.map((l) => [`${period(l.minutes)} ${text(l)}`, percent(l) >= 80]) : [['—']]);
  }), ...locals.map((m) => chip(m.id, m.name, [['無料']])));
  $('limits').replaceChildren(...limits.map((l) => {
    const d = el('div', 'limit'), bar = el('progress', (percent(l) ?? 0) >= 80 ? 'high' : '');
    bar.max = 100; bar.value = percent(l) ?? 0; bar.setAttribute('aria-label', `${nameOf(l.who)} ${period(l.minutes)}`);
    d.append(el('b', '', `${nameOf(l.who)}（${period(l.minutes)}）`), bar, el('b', '', text(l)),
      el('small', '', (percent(l) == null ? 'リセット済みです。次に使うと更新されます' : l.resets_at ? `${when(l.resets_at)} にリセット` : '') + `　確認: ${when(l.checked_at)}`));
    return d;
  }), ...missing.map((w) => el('p', 'none', `${nameOf(w)}：未取得です。「更新」を押すと取得します`)),
    ...locals.map((m) => { const d = el('div', 'limit free'); d.append(el('b', '', m.name), el('b', '', '無料'), el('small', '', 'このPCで動作するため、利用枠はありません')); return d; }),
    el('p', 'note', 'プラン全体の使用率です（このアプリ以外で使った分も含みます）。「更新」を押すと、確認のためClaudeに短いメッセージを送るので、利用枠をごくわずかに使います。'));
  const rows = [['今日', usage.today], ['7日間', usage.week]].flatMap(([name, list]) =>
    list.map((u) => [`${name}　${nameOf(u.who)}`, amount(u.fresh), amount(u.cached), amount(u.output)]));
  $('totals').replaceChildren(rows.length ? table(['', '入力', 'キャッシュ', '出力'], rows) : el('p', 'none', 'まだ使用記録がありません'));
  for (const [box, list, head] of [['bytask', usage.tasks, 'タスク'], ['bybot', usage.bots, 'Bot']]) {
    $(box).replaceChildren(list.length
      ? table([head, '使ったAI', '合計'], list.map((t) => [t.title, t.who.split(',').map((w) => nameOf(w)).join('・'), amount(t.total)]))
      : el('p', 'none', 'まだ使用記録がありません'));
  }
}

function drawRoom() {
  $('room').hidden = !detail;
  if (!detail) return;
  $('roomface').hidden = $('editbot').hidden = $('jobbar').hidden = !detail.bot;
  if (detail.bot) return drawBot(detail);
  const { task, messages } = detail, s = task.status;
  $('title').textContent = task.title;
  $('sub').textContent = `${projectOf(task)} ・ ${STATUS[s]} ・ ${task.searcher ? nameOf(task.searcher) + '→' : ''}${nameOf(task.maker)}${task.checker ? '→' + nameOf(task.checker) : ''}`;
  const typing = detail.searching ? nameOf(task.searcher) + 'が調べています…' : s === 'working' ? nameOf(task.maker) + 'が作業しています…' : s === 'reviewing' ? nameOf(task.checker) + 'がレビューしています…' : '';
  drawLog(messages, typing, undefined, [], ['waiting', 'done'].includes(s) && !!member(task.maker)?.chat);
  $('stop').hidden = !['queued', 'working', 'reviewing'].includes(s);
  $('review').hidden = s !== 'waiting';
  $('again').hidden = !['failed', 'stopped'].includes(s);
  $('undobox').hidden = s !== 'done' || task.undo !== 1;
  $('send').hidden = ['done', 'merging'].includes(s);
  if (s === 'waiting') loadDiff(task);
}
// **太字** だけを見やすくする（文字として組み立てるので、HTMLは動かない）
function rich(text) {
  const d = el('div', 'body');
  text.split(/\*\*([^*\n]+)\*\*/).forEach((s, i) => d.append(i % 2 ? el('b', '', s) : s));
  return d;
}
function pageTag(p) { const d = el('div', 'skilltag pagetag' + (p.error ? ' bad' : ''), p.error ? `読めませんでした：${new URL(p.url).hostname}（${p.error}）` : `読んだページ：${p.title}`); d.title = p.url; return d; }
let jump = false; // 自分が送った直後は、必ずいちばん下へ
function drawLog(messages, typing, bot, proposals = [], canSkill = false) {
  const lastReply = canSkill && messages.findLast((m) => !m.part && !['user', 'system', 'job', 'run', 'propose'].includes(m.who));
  const log = $('log'), atEnd = jump || !log.childElementCount || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const cards = (m) => (detail.rules || []).filter((r) => r.message_id === m.id).map(ruleCard);
  log.replaceChildren(...messages.flatMap((m) => [drawMessage(m), ...cards(m)]));
  function drawMessage(m) {
    if (m.who === 'system') return el('p', 'system', m.text);
    if (m.who === 'job') { const p = el('p', 'system', `${when(m.created_at)}　スケジュール：${m.skill ? `（スキル：${m.skill}）` : ''}${m.text}`); p.append(...(m.pages || []).map(pageTag)); return p; }
    if (m.who === 'propose') { const p = proposals.find((x) => x.message_id === m.id); return p ? proposal(p, m.files) : el('p', 'system', m.text); }
    if (m.who === 'run') {
      const cut = m.text.indexOf('\n'), head = m.text.slice(0, cut), d = el('div', 'run' + (/^(成功|復旧)/.test(head) ? '' : ' bad'));
      d.append(el('b', '', head), el('time', '', when(m.created_at)), el('pre', '', m.text.slice(cut + 1)));
      return d;
    }
    const d = el('div', 'msg ' + m.who), name = el('div', 'name', m.who === 'bot' ? bot.name : nameOf(m.who));
    name.append(el('time', '', new Date(m.created_at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })));
    if (m.who === 'bot') {
      const c = el('button', 'copy', 'コピー');
      c.onclick = async () => { try { await navigator.clipboard.writeText(m.text); c.textContent = 'コピーしました'; } catch { toast('コピーできませんでした'); } };
      name.append(c);
    }
    if (m === lastReply) name.append(draftButton());
    d.append(m.who === 'bot' ? face(bot) : memberFace(m.who), name, ...(m.part ? [el('span', 'skilltag', '調査結果')] : m.skill ? [el('span', 'skilltag', 'スキル：' + m.skill)] : []), rich(m.text), ...(m.files ? [fileRow(m.files)] : []), ...(m.pages || []).map(pageTag));
    return d;
  }
  if (typing) log.append(el('p', 'typing', typing));
  jump = false;
  // 長い返事は、頭から読めるところで止める
  if (atEnd) requestAnimationFrame(() => { const last = [...log.children].findLast((x) => !x.classList.contains('rule')); log.scrollTop = last?.classList.contains('bot') ? last.offsetTop - log.offsetTop - 12 : log.scrollHeight; });
}
const DAYS = [...'日月火水木金土'];
const dayText = (d) => ({ 1111111: '毎日', '0111110': '平日', 1000001: '土日' }[d] || DAYS.filter((_, i) => d[i] === '1').join('・'));
const clock = (t) => t.replace(/^0/, '');
const gap = (n) => (n < 60 ? `${n}分ごと` : `${n / 60}時間ごと`);
function schedText(s) {
  if (s.type === 'every') return gap(s.minutes);
  if (s.type === 'month') return `毎月${s.day}日 ${clock(s.time)}`;
  if (s.type === 'once') return `1回だけ ${when(s.at)}`;
  return `${dayText(s.days)} ${clock(s.time)}`;
}
const RUN = { ok: '成功', bad: '異常', fail: '失敗', timeout: '時間切れ', stopped: '停止', lost: '中断', running: '実行中' };
const jobName = (j) => j.title || j.prompt.split('\n')[0];
function drawJobs(jobs) {
  const busy = jobs.find((j) => j.running), off = jobs.find((j) => !j.enabled && JSON.parse(j.sched).type !== 'once'), next = jobs.filter((j) => j.enabled).sort((a, b) => a.next_at - b.next_at)[0];
  $('jobbar').textContent = busy ? `実行中　${jobName(busy)}` : next ? `スケジュール　次は ${when(next.next_at)}　${jobName(next)}` : off ? 'スケジュール　一時停止中（押すと再開できます）' : jobs.length ? 'スケジュール　終了' : '＋ スケジュールを追加';
  $('jobbar').classList.toggle('paused', !busy && !next && !!off);
  $('joblist').replaceChildren(...jobs.map((j) => {
    const d = el('div', 'job'), row = el('div', 'row'), s = JSON.parse(j.sched), isRun = j.kind === 'run';
    const add = (text, fn) => { const b = el('button', '', text); b.onclick = () => fn(b); row.append(b); };
    const go = (action) => (b) => act(b, () => api(at(current) + '/jobact', { id: j.id, action }));
    if (j.running) add('停止', go('stop'));
    else add('今すぐ実行', (b) => { if (!isRun) $('jobdialog').close(); go('run')(b); });
    if (j.enabled || s.type !== 'once') add(j.enabled ? '一時停止' : '再開', go(j.enabled ? 'pause' : 'resume'));
    if (isRun) add('実行履歴', () => showRuns(j));
    if (!isRun || devices.local) {
      add('編集', () => showJobForm(j));
      add('削除', (b) => { if (confirm(`「${jobName(j)}」を削除しますか？${isRun ? ' 実行履歴も削除されます。' : ''}`)) go('delete')(b); });
    }
    d.append(el('b', '', schedText(s)), el('small', '', j.enabled ? `次は ${when(j.next_at)}` : s.type === 'once' ? '終了' : '一時停止中'));
    if (j.title) d.append(el('p', 'jobname', j.title));
    const sk = !isRun && skills.find((x) => x.id === j.skill_id); if (sk) d.append(el('span', 'skilltag', 'スキル：' + sk.name));
    d.append(el('p', isRun ? 'code' : '', isRun ? j.command : j.prompt));
    if (j.last_status) d.append(el('p', 'lastrun' + (['ok', 'running'].includes(j.last_status) ? '' : ' bad'), `前回 ${when(j.last_run)}　${RUN[j.last_status]}`));
    d.append(row);
    return d;
  }));
  if (!jobs.length) $('joblist').append(el('p', 'none', 'まだありません'));
}
// 外部ツールで変える前の確認欄。見えている内容が、そのまま保存される
const TOOL = {
  wordpress: { name: 'WordPress', mark: 'W', what: '記事の閲覧、作成、公開', pass: 'アプリケーションパスワード', first: 'ブログ', ask: 'この内容を、下書きに保存しますか？', ok: 'OK（下書きに保存）', running: '保存しています…', done: '下書きに保存しました',
    about: 'Botが、記事の閲覧と、新しい記事の作成ができるようになります。公開するか、日時を予約するか、下書きに保存するかは、あなたが毎回選びます。Botの設定で「自動投稿」をオンにしたときだけ、スケジュールの記事を自動で公開します。今ある記事の上書き・削除はできません。', gone: 'WordPressの記事には影響しません。' },
  notion: { name: 'Notion', mark: 'N', what: 'ページとデータベースの閲覧、ページの作成', pass: 'APIトークン', first: 'Notion', ask: 'この内容で、ページを作成しますか？', ok: 'OK（ページを作成）', running: '作成しています…', done: 'ページを作成しました',
    about: 'Botが、許可したページの閲覧と、新しいページの作成ができるようになります。ページは、あなたがOKを押してから作成されます。今あるページの上書き・削除はできません。', gone: 'Notionのページには影響しません。' },
  github: { name: 'GitHub', mark: 'G', what: 'コード・Issue・PRの閲覧、Issueの作成、ファイルの保存', pass: 'トークン', first: 'GitHub', ask: 'この内容で、Issueを作成しますか？', ok: 'OK（Issueを作成）', running: '作成しています…', done: 'Issueを作成しました',
    about: 'Botが、許可したリポジトリの閲覧と、新しいIssueの作成、非公開のリポジトリへのファイル（.md .txt .csv .tsv）の保存ができるようになります。どちらも、あなたがOKを押してから行われます。コードの変更・マージ・削除はできません。', gone: 'GitHubのリポジトリには影響しません。' },
  comfy: { name: 'ComfyUI', mark: 'C', what: '画像の作成', first: 'ComfyUI',
    about: 'Botが、このPCのComfyUIで画像を作れるようになります。「〜の画像を作って」と頼むと、会話に届きます。自動投稿のアイキャッチ画像にも使えます。文字はきれいに描けず、人物の手や顔が崩れることがあります。' },
};
const SELF = { ask: 'この設定に変えますか？', ok: 'OK（変更する）', running: '変えています…', done: '設定を変えました' }; // Bot自身の設定の変更
const toolPlace = (t) => (t.kind === 'comfy' ? t.error || 'このPC' : t.kind === 'wordpress' ? new URL(t.url).host : t.login);
const toolInfo = (t) => (t.name === TOOL[t.kind].name ? '' : TOOL[t.kind].name + ' ・ ') + toolPlace(t);
const PSTATE = { auto: '自動投稿を準備しています', cancelled: 'キャンセルしました' };
function article(text) { // 見出しの記号は、見出しとして見せる
  const d = el('div', 'body');
  for (const [i, part] of text.split(/^#{1,4}[ \t]+(.+)$/m).entries()) {
    if (i % 2) d.append(el('h4', '', part)); else if (part.trim()) d.append(...rich(part.trim()).childNodes);
  }
  return d;
}
const openBody = new Map(); // 描き直しても、開け閉めと読んでいる位置を保つ
let canBack = false, canPublish = false; // 開き直す前の古いKageroでは、公開のボタンを出さない
const FILE = { ask: 'このファイルを保存しますか？', ok: 'OK（保存）', running: '保存しています…', done: 'ファイルを保存しました' };
const FILE_UP = { ask: 'このファイルを更新しますか？', ok: 'OK（更新）', running: '更新しています…', done: 'ファイルを更新しました' };
const HOW = { publish: { running: '公開しています…', done: '公開しました' }, future: { running: '予約しています…', done: '公開を予約しました' }, back: { done: '下書きに戻しました' } };
const sendProposal = (room, p, more) => api(at(room) + '/propose', { id: p.id, ...more });
let booking = null; // 日時を選んでいる確認欄
function book(p) {
  booking = { p, room: current };
  $('bookname').textContent = p.args.title; $('bookerr').textContent = '';
  const next = new Date(Date.now() + 5 * 60_000 + 3_600_000); next.setMinutes(0, 0, 0);
  $('bookat').min = localTime(Date.now() + 6 * 60_000); $('bookat').value = localTime(next.getTime());
  $('bookdialog').showModal();
}
function proposal(p, files = []) {
  const file = p.action === 'save_file', own = p.kind === 'self', k = { ...(own ? SELF : TOOL[p.kind]), ...HOW[p.args.how], ...(file && (p.args.sha ? FILE_UP : FILE)) }, post = canPublish && p.kind === 'wordpress'; if (post) k.ask = 'この記事をどうしますか？';
  const d = el('div', 'propose ' + p.status), open = ['waiting', 'failed'].includes(p.status), box = el('details'), body = p.args.diff ? el('pre', 'body') : file ? el('div', 'body', p.args.body) : article(p.args.body), at0 = openBody.get(p.id);
  d.append(el('strong', '', open ? k.ask : k[p.status] || PSTATE[p.status]), el('small', '', own ? 'このBotの設定' : `${p.tool} ・ ${toolPlace(p)}${p.args.parent ? ` ・ ${file ? '保存先' : '作成場所'}: ${p.args.parent}` : ''}`), el('h3', '', p.args.title));
  if (files.length) d.append(fileRow(files));
  if (p.status === 'auto') d.append(el('p', '', p.result));
  if (p.status === 'waiting' && p.args.why) d.append(el('p', 'err', `自動投稿を見送りました：${p.args.why}`));
  if (p.args.review && p.status !== 'auto') d.append(el('small', '', `レビュー：${p.args.review}${p.args.auto ? ' ・ 自動投稿' : ''}`));
  if (p.args.plain) d.append(el('small', '', p.args.plain));
  if (p.args.diff) showDiff(body, { stat: '', diff: p.args.diff });
  box.append(el('summary', '', p.args.diff || own ? '変わるところ' : `${file ? '内容' : '本文'}（${[...p.args.body].length.toLocaleString()}文字）`), body); box.open = at0?.open ?? open;
  const keep = () => openBody.set(p.id, { open: box.open, top: body.scrollTop });
  box.ontoggle = body.onscroll = keep;
  if (at0?.top) requestAnimationFrame(() => { body.scrollTop = at0.top; });
  d.append(box);
  if (p.status === 'failed') d.append(el('p', 'err', p.result));
  if (own && p.status === 'done') d.append(el('p', '', p.result));
  if (p.args.how === 'future' && ['running', 'done'].includes(p.status)) d.append(el('p', '', `公開する日時：${when(p.args.at)}`));
  if (open && !own && /要確認/.test(p.args.title + p.args.body)) d.append(el('p', 'err', '「要確認」と書かれた箇所が残っています。'));
  if (open) {
    const row = el('div', 'row'), send = (action, how) => (e) => act(e.target, () => sendProposal(current, p, { action, how }));
    const ok = el('button', post ? '' : 'primary', post ? '下書きに保存' : p.status === 'failed' ? '再試行' : k.ok), no = el('button', '', 'キャンセル');
    ok.onclick = send('ok'); no.onclick = send('cancel');
    if (post) {
      const pub = el('button', 'primary', '公開する'), later = el('button', '', '日時を予約');
      pub.onclick = (e) => { if (confirm(`「${p.args.title}」を ${toolPlace(p)} に公開します。誰でも読めるようになります。よろしいですか？`)) send('ok', 'publish')(e); };
      later.onclick = () => book(p); row.append(pub, later);
    }
    row.append(ok, no); d.append(row);
  }
  if (/^https?:\/\//.test(p.link)) { const a = el('a', '', k.name + 'で開く'); a.href = p.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; d.append(a); }
  if (p.status === 'done' && p.args.how === 'publish' && p.kind === 'wordpress' && canBack) {
    const b = el('button', '', '下書きに戻す');
    b.onclick = (e) => { if (confirm(`「${p.args.title}」を下書きに戻しますか？ サイトに表示されなくなります。`)) act(e.target, () => sendProposal(current, p, { action: 'back' })); };
    d.append(b);
  }
  return d;
}
$('bookclose').onclick = () => $('bookdialog').close();
$('bookform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('bookerr').textContent = '';
    try { await sendProposal(booking.room, booking.p, { action: 'ok', how: 'future', at: new Date($('bookat').value).getTime() }); $('bookdialog').close(); }
    catch (err) { $('bookerr').textContent = err.message; }
  });
};
function drawBot({ bot, messages, jobs, proposals, publish, drawing }) {
  canPublish = !!publish; canBack = bot.auto !== undefined;
  drawJobs(jobs);
  $('title').textContent = bot.name;
  $('sub').textContent = `${nameOf(bot.ai)}${bot.auto ? ' ・ 自動投稿オン' : ''} ・ ${bot.role.split('\n')[0]}`;
  $('roomface').replaceChildren(face(bot, ''));
  drawLog(messages, bot.status === 'thinking' && proposals.at(-1)?.status !== 'auto' ? (drawing ? '画像を描いています…' : bot.name + 'が考えています…') : '', bot, proposals, bot.status !== 'thinking' && messages.some((m) => ['user', 'job'].includes(m.who)));
  if (!messages.length) $('log').append(el('p', 'typing', `${bot.name}に話しかけてみてください`));
  $('stop').hidden = bot.status !== 'thinking';
  $('review').hidden = true;
  $('again').hidden = !['failed', 'stopped'].includes(bot.status);
  $('undobox').hidden = true;
  $('send').hidden = false;
}
function showDiff(box, d) {
  const lines = d.diff.split('\n');
  box.replaceChildren(d.stat && d.stat + '\n\n', ...lines.slice(0, 3000).map((l) =>
    el('span', /^\+(?!\+\+)/.test(l) ? 'add' : /^-(?!--)/.test(l) ? 'del' : '', l + '\n')), lines.length > 3000 ? '…（長いため、以降は省略しています）' : '');
}
async function loadDiff(task) {
  const key = task.id + ':' + task.updated_at;
  if (key === diffKey) return;
  diffKey = key;
  try {
    const d = await api(`/tasks/${task.id}/diff`);
    if (key !== diffKey) return;
    if (!d.diff) return void ($('diff').textContent = 'ファイルの変更はありません');
    showDiff($('diff'), d);
  } catch (e) { diffKey = ''; $('diff').textContent = e.message; }
}

for (const b of $('tabs').children) b.onclick = () => { goTab(b.dataset.tab); if (tab === 'members') loadEngines(); if (tab === 'settings') loadSettings(); };
$('tolist').onclick = () => goTab('projects');
narrow.onchange = () => { draw(); sync(); };
$('meter').onclick = () => goTab('usage');
// ---- 右の列（環境・動いているもの・ターミナル）----
const roomy = matchMedia('(min-width:1181px)');
let terms = [], place = null, placeId = '', peek = false; // peek = 狭い画面で、一時的に開いている
let keep = true; try { keep = localStorage.getItem('side') !== 'closed'; } catch { /* 覚えられないだけ */ }
const pickedTerm = new Map(), outs = new Map(); // 場所ごとに開いているターミナル / 番号ごとの出力
const herePlace = () => (inRoom() ? (typeof current === 'number' ? 't' + current : current || '') : tab === 'projects' && project ? 'p' + project : '');
const sideOpen = () => !!herePlace() && (roomy.matches ? keep : peek);
function setSide(on) {
  if (roomy.matches) { keep = on; try { localStorage.setItem('side', on ? 'open' : 'closed'); } catch { /* 同上 */ } } else peek = on;
  drawSide(); loadPlace();
}
const myTerms = () => terms.filter((t) => t.place === place?.key);
const nowTerm = () => { const mine = myTerms(), id = pickedTerm.get(place?.key); return id === 0 ? undefined : mine.find((t) => t.id === id) || mine.at(-1); };
async function loadPlace() {
  const id = herePlace();
  if (!id || !sideOpen()) return;
  try { const p = await api('/place?id=' + id); if (id === herePlace()) { place = p; placeId = id; drawSide(); } } catch (e) { if (id === herePlace()) toast(e.message, true); }
}
function drawSide() {
  const id = herePlace(), on = sideOpen();
  for (const b of document.querySelectorAll('[data-side]')) b.setAttribute('aria-pressed', on);
  $('side').hidden = !on;
  if (!on) return;
  if (id !== placeId) { place = null; placeId = id; loadPlace(); }
  const task = inRoom() ? detail?.task : null, row = (k, v) => { const d = el('div', 'envrow'); d.append(el('span', '', k), el('span', '', v)); return d; };
  const rows = [row('プロジェクト', place?.name ?? '…')], git = place?.git;
  if (git?.branch) rows.push(row('ブランチ', git.branch));
  if (git) rows.push(row(place.working ? 'AIの変更' : '変更', git.count ? git.count + 'ファイル' : 'なし'));
  if (git?.count) {
    const ul = el('ul', 'files');
    ul.append(...git.files.slice(0, 6).map((f) => { const li = el('li', '', `${{ A: '追加', D: '削除' }[f.mark] || '変更'}　${f.name}`); li.title = f.name; return li; }));
    if (git.count > 6) ul.append(el('li', '', `ほか${git.count - 6}ファイル`));
    rows.push(ul);
  }
  if (task) rows.push(...(task.searcher ? [row('調査担当', nameOf(task.searcher))] : []), row('作成担当', nameOf(task.maker)), row('レビュー担当', task.checker ? nameOf(task.checker) : 'なし'));
  else if (detail?.bot && inRoom()) rows.push(row('使うAI', nameOf(detail.bot.ai)));
  if (place?.working) rows.push(el('p', 'envnote', 'AIの変更は、「OK」を押すまで、フォルダとターミナルには反映されません。'));
  if (place?.error) rows.push(el('p', 'envnote err', place.error));
  $('env').replaceChildren(...rows);
  $('openfolder').hidden = !devices.local; $('opencursor').hidden = !place?.cursor; $('seediff').hidden = !git?.count;

  const run = (title, note, stop, open) => { const d = el('div', 'runrow'), s = el('span'), b = el('button', '', '停止'); s.append(el('b', '', title), el('small', '', note)); s.title = title; b.onclick = () => act(b, stop); d.append(s, b);
    if (open) { const o = el('button', '', '見る'); o.onclick = open; b.before(o); } return d; };
  const busy = [...terms.filter((t) => t.busy).map((t) => run(t.cmd, `ターミナル・${folder(t.cwd) || t.cwd}`, () => api(`/terms/${t.id}/stop`, {}), t.id === nowTerm()?.id ? null : () => showTerm(t))),
    ...tasks.filter((t) => ['queued', 'working', 'reviewing'].includes(t.status)).map((t) => run(t.title, `タスク・${STATUS[t.status]}`, () => api(`/tasks/${t.id}/stop`, {}), t.id === current ? null : () => openRoom(t.id))),
    ...bots.filter((b) => b.status === 'thinking').map((b) => run(b.name, 'Bot・考え中', () => api(`/bots/${b.id}/stop`, {}), 'b' + b.id === current ? null : () => openRoom('b' + b.id))),
    ...jobs.filter((j) => j.running).map((j) => run(jobName(j), j.bot, () => api(`/bots/${j.bot_id}/jobact`, { id: j.id, action: 'stop' })))];
  $('running').replaceChildren(...(busy.length ? busy : [el('p', 'none', 'ありません')]));

  $('termbox').hidden = !devices.local;
  const wide = $('side').classList.contains('wide'), word = wide ? 'ターミナルを狭くする' : 'ターミナルを広げる';
  $('termwide').textContent = wide ? '＞＞' : '＜＜'; $('termwide').title = word; $('termwide').setAttribute('aria-label', word);
  if (!devices.local) return;
  const mine = myTerms(), t = nowTerm(), tabBtn = (text, on, id) => { const b = el('button', '', text); b.setAttribute('aria-pressed', on); b.onclick = () => { pickedTerm.set(place.key, id); drawSide(); $('termline').focus(); }; return b; };
  $('termtabs').hidden = !mine.length;
  $('termtabs').replaceChildren(...mine.map((x) => tabBtn((x.busy ? '● ' : '') + (x.cmd.split('\n')[0].slice(0, 24) || '新しい'), x === t, x.id)), tabBtn('＋', !t, 0));
  $('termtabs').lastElementChild.setAttribute('aria-label', '新しいターミナル');
  $('termcwd').textContent = t?.busy ? '実行中です。入力を求められたら、ここに入力できます' : `PS ${t?.cwd ?? place?.folder ?? ''}>`;
  $('termline').placeholder = t?.busy ? '' : '例: npm test'; $('termline').disabled = !place;
  $('termstop').hidden = !t?.busy; $('termshow').hidden = $('termclose').hidden = !t;
  drawOut(t);
}
function drawOut(t) {
  const box = $('termout'), o = t && outs.get(t.id), atEnd = box.dataset.id !== String(t?.id) || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const text = o ? o.text + o.tail : '';
  if (t && !o) loadOut(t.id);
  if (box.dataset.id === String(t?.id) && box.textContent === text) return;
  box.dataset.id = String(t?.id); box.textContent = text;
  if (atEnd) { box.scrollTop = box.scrollHeight; box.scrollLeft = 0; }
}
const loadingOut = new Set(), moreOut = new Set();
async function loadOut(id) {
  if (loadingOut.has(id)) return void moreOut.add(id);
  loadingOut.add(id);
  try {
    do {
      moreOut.delete(id);
      const old = outs.get(id), r = await api(`/terms/${id}?from=${old?.end ?? 0}`);
      const joined = old && r.from === old.end ? old.text + r.text : r.text, text = joined.slice(-200_000);
      outs.set(id, { text, end: r.end, at: r.at, tail: r.tail });
      if (nowTerm()?.id === id && !$('side').hidden) drawOut(nowTerm());
    } while (moreOut.has(id));
  } catch { /* 閉じたターミナル */ } finally { loadingOut.delete(id); }
}
function showTerm(t) { // その場所のターミナルを開く
  const p = projects.find((x) => x.path.toLowerCase() === t.place);
  pickedTerm.set(t.place, t.id);
  if (place?.key !== t.place || !herePlace()) {
    const b = t.place === 'home' && bots.find((x) => !x.project_id);
    if (p) { goTab('projects'); project = p.id; } else if (b) return void (openRoom('b' + b.id), setSide(true)); else return toast('この場所のプロジェクトかBotが、一覧にありません');
  }
  draw(); setSide(true);
}
for (const b of document.querySelectorAll('[data-side]')) b.onclick = () => setSide(!sideOpen());
$('sideclose').onclick = () => setSide(false);
roomy.onchange = () => { peek = false; draw(); };
$('termwide').onclick = () => { $('side').classList.toggle('wide'); drawSide(); $('termout').scrollTop = $('termout').scrollHeight; };
$('openfolder').onclick = (e) => act(e.target, () => api('/place/open', { id: placeId }));
$('opencursor').onclick = (e) => act(e.target, () => api('/place/cursor', { id: placeId }));
$('diffclose').onclick = () => $('diffdialog').close();
$('seediff').onclick = (e) => act(e.target, async () => { showDiff($('diffall'), await api('/place/diff?id=' + placeId)); $('diffdialog').showModal(); });
$('termstop').onclick = (e) => act(e.target, () => api(`/terms/${nowTerm().id}/stop`, {}));
$('termclose').onclick = (e) => { const t = nowTerm(); if (t.busy && !confirm(`「${t.cmd}」を実行中です。停止して閉じますか？`)) return; act(e.target, async () => { await api(`/terms/${t.id}/close`, {}); outs.delete(t.id); pickedTerm.delete(t.place); }); };
let hist = 0; // さかのぼっている数
$('termline').oninput = () => { hist = 0; const s = $('termline').style; s.height = 'auto'; s.height = $('termline').scrollHeight + 2 + 'px'; };
$('termline').onkeydown = (e) => {
  if (e.isComposing) return;
  const box = $('termline'), list = nowTerm()?.history || [];
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('termform').requestSubmit(); }
  else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !box.value.includes('\n') && list.length) {
    const next = Math.min(list.length, Math.max(0, hist + (e.key === 'ArrowUp' ? 1 : -1)));
    e.preventDefault(); box.value = next ? list.at(-next) : ''; box.oninput(); hist = next;
  }
};
let sending = false;
$('termform').onsubmit = async (e) => {
  e.preventDefault();
  if (sending) return;
  const box = $('termline'), line = box.value; let t = nowTerm();
  if (!t?.busy && !line.trim()) return;
  sending = true;
  try {
    let id = t?.id;
    if (!id) { ({ id } = await api('/terms', { id: placeId })); pickedTerm.set(place.key, id); }
    await api(`/terms/${id}/input`, { line });
    box.value = ''; box.oninput();
    $('termout').scrollTop = $('termout').scrollHeight;
    await refresh();
  } catch (err) { toast(err.message, true); } finally { sending = false; }
};
// 選んだ文字か、最後のコマンドの結果を、会話の入力欄に写す。送るのは本人
$('termshow').onmousedown = (e) => e.preventDefault(); // 選んだ文字が消えないように
$('termshow').onclick = async () => {
  if (!inRoom() || $('room').hidden || $('send').hidden) return toast('送りたい相手の会話を開いてから押してください');
  const t = nowTerm(), sel = getSelection();
  let s = sel.rangeCount && $('termout').contains(sel.anchorNode) && $('termout').contains(sel.focusNode) ? sel.toString().trim() : '';
  if (!s) { await loadOut(t.id); const o = outs.get(t.id); s = (o.text.slice(Math.max(0, o.at - (o.end - o.text.length))) + o.tail).trim(); }
  if (!s) return toast('まだ出力がありません');
  if (s.length > 4000) s = s.slice(0, 500) + '\n…（途中は省略）…\n' + s.slice(-3500);
  const box = $('text');
  box.value = (box.value.trim() ? box.value.trimEnd() + '\n\n' : '') + 'ターミナルの結果です。\n```\n' + s + '\n```\n';
  if (!roomy.matches) setSide(false);
  box.oninput(); box.focus(); box.scrollTop = box.scrollHeight;
};
$('reload').onclick = (e) => act(e.target, () => api('/usage/refresh', {}));
$('back').onclick = () => goTab(from || tab);
$('stop').onclick = (e) => act(e.target, () => api(at(current) + '/stop', {}));
$('retry').onclick = (e) => act(e.target, () => api(at(current) + '/retry', {}));
$('undo').onclick = (e) => { if (confirm('このタスクで取り込んだ変更を取り消して、取り込む前の状態に戻しますか？')) act(e.target, () => api(`/tasks/${current}/undo`, {})); };
$('ok').onclick = (e) => act(e.target, () => api(`/tasks/${current}/approve`, {}));
$('fix').onclick = () => { $('text').placeholder = '修正してほしい内容を入力してください'; $('text').focus(); };
$('text').oninput = () => { slashMenu(); $('text').style.height = 'auto'; $('text').style.height = $('text').scrollHeight + 2 + 'px'; };
$('text').onkeydown = (e) => { 
  if (menuKey(e) || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // 229 = 変換の確定
  if (!(e.ctrlKey || e.metaKey || (look.send === 'enter' && !e.shiftKey && !e.altKey))) return;
  e.preventDefault();
  const b = $('send').querySelector('.primary');
  if (!e.repeat && !b.disabled) $('send').requestSubmit(b); // 送っている間に、もう一度送らない
};
$('send').onsubmit = (e) => {
  e.preventDefault();
  const text = $('text').value, skill = pickedSkill()?.id;
  const room = current, files = [...((canAttach() && attaches.get(room)) || [])];
  if (!text.trim() && !skill && !files.length) return;
  if (files.some((f) => f.busy)) return toast('ファイルを読み込んでいます。少し待ってから送信してください');
  act(e.submitter, async () => { await api(at(room) + '/message', { text, skill, ...(files.length && { files: files.map(({ name, data }) => ({ name, data })) }) }); attaches.set(room, (attaches.get(room) || []).filter((f) => !files.includes(f))); drafts.delete(room); picks.delete(room); if (current !== room) return; jump = true; $('text').value = ''; $('text').oninput(); });
};

for (const b of document.querySelectorAll('[data-new]')) b.onclick = async () => {
  try {
    const known = projects.map((p) => p.path.toLowerCase()), found = await api('/folders');
    const list = [...projects, ...found.filter((f) => !known.includes(f.path.toLowerCase()))];
    const keep = (tab === 'projects' && projects.find((p) => p.id === project)?.path) || $('project').value;
    $('project').replaceChildren(...list.map((p) => { const o = el('option', '', p.name); o.value = p.path; return o; }));
    const o = el('option', '', 'ほかのフォルダ…'); o.value = ''; $('project').append(o);
    if (list.some((p) => p.path === keep)) $('project').value = keep;
    members = await api('/members'); fillMembers(); fillSkills('newskill');
    $('project').onchange(); $('new').showModal(); $('prompt').focus();
  } catch (e) { toast(e.message, true); }
};
const option = (value, text) => { const o = el('option', '', text); o.value = value; return o; };
const pick = (role) => members.filter((m) => m[role] && !m.removed);
function fill(select, options, wanted) {
  select.replaceChildren(...options);
  select.value = wanted;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}
function fillMembers() {
  const web = pick('web'); $('searchpick').hidden = !web.length;
  fill($('searcher'), [option('', 'なし'), ...web.map((m) => option(m.id, m.name))], $('searcher').value); $('searcher').onchange();
  fill($('maker'), pick('make').map((m) => option(m.id, m.name)), $('maker').value || 'claude');
  $('maker').onchange();
}
$('searcher').onchange = () => { $('searchnote').hidden = !$('searcher').value; };
$('maker').onchange = () => {
  const keep = $('checker').options.length ? $('checker').value : 'codex';
  const list = pick('check').filter((m) => m.id !== $('maker').value);
  $('checker').replaceChildren(...list.map((m) => option(m.id, m.name)), option('', 'なし（おまかせ）'));
  $('checker').value = keep && !list.some((m) => m.id === keep) ? list[0].id : keep;
};
$('project').onchange = () => { $('otherrow').hidden = $('project').value !== ''; };
for (const b of document.querySelectorAll('[data-pick]')) b.onclick = () => act(b, async () => {
  b.textContent = '選択中…'; b.title = '選択画面が見えない場合は、このウィンドウの後ろを確認してください';
  let path; try { ({ path } = await api('/folders/pick', {})); } finally { b.textContent = '参照…'; b.title = ''; }
  if (path) $(b.dataset.pick).value = path;
});
$('cancel').onclick = () => $('new').close();
$('notes').onclick = () => openProject(projects.find((p) => p.id === project));
$('pfoldersel').onchange = () => { $('potherrow').hidden = $('pfoldersel').value !== ''; };
$('projectcancel').onclick = () => $('projectdialog').close();
$('projectremove').onclick = (e) => removeProject(e.target, editingProject);
$('pdelete').onclick = (e) => removeProject(e.target, projects.find((p) => p.id === project));
function removeProject(button, p) {
  if (!confirm(`プロジェクト「${p.name}」を削除しますか？\nKageroの一覧から外します。フォルダの内容、タスクの記録、Botは削除されません。`)) return;
  act(button, async () => { await api(`/projects/${p.id}/remove`, {}); project = null; $('projectdialog').close(); });
}
$('projectform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('projecterr').textContent = '';
    try {
      if (editingProject) await api(`/projects/${editingProject.id}`, { name: $('pname').value, notes: $('pnotes').value });
      else project = (await api('/projects', { path: $('pfoldersel').value || $('pother').value })).id;
      $('projectdialog').close();
    } catch (err) { $('projecterr').textContent = err.message; }
  });
};
$('newform').onsubmit = (e) => {
  e.preventDefault();
  const data = { project: $('project').value || $('other').value, prompt: $('prompt').value, maker: $('maker').value, searcher: $('searcher').value, checker: $('checker').value, skill: $('newskill').value };
  act(e.submitter, async () => {
    $('newerr').textContent = '';
    try { const { id } = await api('/tasks', data); $('new').close(); $('prompt').value = ''; $('newskill').value = ''; openRoom(id); }
    catch (err) { $('newerr').textContent = err.message; }
  });
};

// ---- Botの作成と設定 ----
let editing = null, icon; // icon: undefined=変えない / null=文字 / 文字列=新しい画像
const ctx = $('boticon').getContext('2d');
function letterIcon() {
  ctx.fillStyle = '#0e7490'; ctx.fillRect(0, 0, 192, 192);
  ctx.fillStyle = '#fff'; ctx.font = '700 96px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText([...$('botname').value.trim()][0] || '？', 96, 102);
}
function drawIcon(source, w, h) {
  const n = Math.min(w, h);
  ctx.clearRect(0, 0, 192, 192);
  ctx.drawImage(source, (w - n) / 2, (h - n) / 2, n, n, 0, 0, 192, 192);
}
const usesLetter = () => icon === null || (icon === undefined && !editing?.has_icon);
let canPaint = false; // ComfyUIに接続しているか
async function openBotDialog(bot) {
  try {
    members = await api('/members'); canPaint = tools.some((t) => t.kind === 'comfy' && !t.error);
    fill($('botai'), pick('chat').map((m) => option(m.id, m.name)), bot?.ai || 'claude');
    fill($('botproject'), [option('', 'なし（全体を見る）'), ...projects.map((p) => option(p.id, p.name))], String((bot ? bot.project_id : tab === 'projects' && project) || ''));
    const chosen = JSON.parse(bot?.tools || '[]');
    $('bottoollist').replaceChildren(...tools.map((t) => {
      const l = el('label', 'checkrow'), c = el('input'), s = el('span', '', t.name); c.type = 'checkbox'; c.value = t.id; c.checked = chosen.includes(t.id);
      s.append(el('small', '', t.kind === 'comfy' ? '「〜の画像を作って」と頼むと、このPCで描きます' + (t.error ? '。今は使えません: ' + t.error : '') : toolInfo(t))); l.append(c, s); return l;
    }));
    $('botsearch').checked = !!bot?.search; $('botsearchbox').hidden = !pick('web').length;
    $('botrecords').checked = !!bot?.records; $('botrecordbox').hidden = bots.length > 0 && bots[0].records === undefined;
    const auto = bot?.auto ? JSON.parse(bot.auto) : null; $('botautoimage').value = auto?.image || ''; $('botautopic').hidden = !canPaint && !auto?.image; $('botauto').checked = !!auto;
    botToolState(auto);
    editing = bot; icon = undefined;
    $('bottitle').textContent = bot ? 'Botの設定' : 'Botを作成';
    $('botsave').textContent = bot ? '保存' : '作成';
    $('botrulebox').hidden = !bot || !rules;
    $('botremove').hidden = !bot; $('boterr').textContent = '';
    $('botname').value = bot?.name || ''; $('botrole').value = bot?.role || '';
    letterIcon();
    if (bot?.has_icon) { const i = face(bot); await i.decode(); drawIcon(i, i.naturalWidth, i.naturalHeight); }
    $('botdialog').showModal(); if (!bot) $('botname').focus();
  } catch (e) { toast(e.message, true); }
}
const botTools = () => [...$('bottoollist').querySelectorAll('input')];
function botToolState(auto) {
  const wps = tools.filter((t) => t.kind === 'wordpress' && botTools().some((c) => c.checked && Number(c.value) === t.id)), ai = $('botai').value, base = (id) => member(id)?.base || id;
  fill($('botautotool'), wps.map((t) => option(t.id, `${t.name}（${toolPlace(t)}）`)), String(auto?.tool || $('botautotool').value || wps[0]?.id || ''));
  const readers = pick('chat').filter((m) => base(m.id) !== base(ai)), kept = auto?.reviewer || $('botautoai').value;
  fill($('botautoai'), readers.map((m) => option(m.id, m.name)), readers.some((m) => m.id === kept) ? kept : readers[0]?.id || '');
  $('botautobox').hidden = !member(ai)?.tools || !wps.length || !readers.length || (bots.length > 0 && bots[0].auto === undefined);
  $('botautoset').hidden = !$('botauto').checked;

  const can = member($('botai').value)?.tools;
  for (const c of botTools()) c.disabled = !can;
  const web = member(ai)?.web; $('botsearch').disabled = !web;
  $('botsearchnote').textContent = web ? '必要なときにWebを検索し、出典を付けて答えます。検索した分、使用量が増えます。自動投稿の記事では使いません。' : 'Web検索は、現在ClaudeとCodexのBotでのみ使えます。';
  $('botrecords').disabled = !can;
  $('botrecordnote').textContent = can ? 'タスク、スケジュール、使用量、過去の会話を見られるようになります。変更はできません。プロジェクトを選んだBotは、そのプロジェクトの分だけを見ます。見た内容はClaudeに送信されます。' : 'Kageroの記録は、現在ClaudeのBotでのみ見られます。';
  $('bottools').hidden = !tools.length;
  $('bottoolnote').textContent = can ? '選択すると、このBotが使えるようになります。記事やページの作成は、「自動投稿」をオンにした場合を除き、毎回あなたのOKを待ちます。読み込んだ内容はClaudeに送信されます。' : '外部ツールは、現在ClaudeのBotでのみ使えます。';
}
$('botai').onchange = $('bottoollist').onchange = $('botauto').onchange = () => botToolState();
for (const b of document.querySelectorAll('[data-newbot]')) b.onclick = () => openBotDialog(null);
$('editbot').onclick = () => openBotDialog(detail.bot);
// ---- スケジュール ----
let editingJob = null;
$('jobdays').append(...[1, 2, 3, 4, 5, 6, 0].map((i) => { const l = el('label'), c = el('input'); c.type = 'checkbox'; c.value = i; l.append(c, el('span', '', DAYS[i])); return l; }));
const dayBoxes = [...$('jobdays').querySelectorAll('input')];
function showJobs(view = 'jobview') { for (const v of ['jobview', 'runview', 'jobform']) $(v).hidden = v !== view; }
$('jobevery').append(...[5, 10, 15, 30, 60, 120, 180, 360, 720].map((n) => option(n, gap(n))));
$('jobday').append(...Array.from({ length: 31 }, (_, i) => option(i + 1, `${i + 1}日${i > 27 ? '（ない月は末日）' : ''}`)));
function jobFields() {
  const type = $('jobtype').value, isRun = $('jobkind').value === 'run', read = $('jobread').value;
  $('jobevery').hidden = type !== 'every'; $('jobday').hidden = type !== 'month'; $('jobat').hidden = type !== 'once';
  $('jobtime').hidden = !['week', 'month'].includes(type); $('jobdays').hidden = type !== 'week';
  $('runfields').hidden = !isRun; $('jobpc').hidden = devices.local;
  const ai = nameOf(detail.bot.ai), local = member(detail.bot.ai)?.local;
  $('jobreadnote').textContent = read === 'never' ? '' : `出力は${ai}に送信されます${local ? '（このPCの中だけで処理します）' : '。パスワードなどが出力されないコマンドにしてください'}。`;
  $('jobskillbox').hidden = isRun || !skills.length;
  $('jobprompt').hidden = $('jobpromptlabel').hidden = isRun && read === 'never';
  $('jobpromptlabel').textContent = isRun ? 'AIに確認してほしい点（任意）' : '依頼内容';
  $('jobprompt').placeholder = isRun ? '例: 残り容量が50GBより少なければ異常とする' : '例: 今週の予定を立てるための質問を3つ、やさしく聞いて';
}
for (const id of ['jobtype', 'jobkind', 'jobread']) $(id).onchange = jobFields;
const localTime = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
function showJobForm(j) {
  const s = j ? JSON.parse(j.sched) : { type: 'week' };
  editingJob = j;
  $('jobtitle').textContent = j ? 'スケジュールを編集' : 'スケジュールを追加';
  $('jobkind').value = j?.kind || 'ask'; $('jobkind').options[1].disabled = !devices.local;
  $('jobname').value = j?.title || ''; $('jobtype').value = s.type;
  $('jobevery').value = s.minutes || 60; $('jobday').value = s.day || 1; $('jobtime').value = s.time || '05:00';
  $('jobat').value = localTime(s.at || Math.ceil(Date.now() / 3_600_000) * 3_600_000);
  for (const c of dayBoxes) c.checked = !s.days || s.days[c.value] === '1';
  $('jobcommand').value = j?.command || ''; $('jobcwd').value = j?.cwd || ''; $('joblimit').value = j?.minutes || 30;
  $('jobread').value = j?.kind === 'run' ? j.read : 'fail'; $('jobnotify').value = j?.kind === 'run' ? j.notify : 'fail';
  $('jobprompt').value = j?.prompt || ''; $('joberr').textContent = '';
  fillSkills('jobskill', j?.skill_id); jobFields(); showJobs('jobform');
}
async function showRuns(j) {
  try {
    const runs = await api(`${at(current)}/runs?job=${j.id}`);
    $('runtitle').textContent = `${jobName(j)}の実行履歴`;
    $('runlist').replaceChildren(...runs.map((r) => {
      const d = el('details', 'runitem'), sm = el('summary', ['ok', 'running'].includes(r.status) ? '' : 'bad', `${when(r.started_at)}　${RUN[r.status]}`);
      if (r.ended_at) sm.append(el('small', '', `${Math.max(1, Math.round((r.ended_at - r.started_at) / 1000))}秒`));
      d.append(sm); if (r.comment) d.append(rich(r.comment)); d.append(el('pre', '', r.output || '（出力はありません）'));
      return d;
    }), ...(runs.length ? [] : [el('p', 'none', 'まだ実行されていません')]));
    showJobs('runview');
  } catch (e) { toast(e.message, true); }
}
$('runback').onclick = () => showJobs();
$('jobbar').onclick = () => { if (detail.jobs.length) showJobs(); else showJobForm(null); $('jobdialog').showModal(); };
$('addjob').onclick = () => showJobForm(null);
$('jobclose').onclick = () => $('jobdialog').close();
$('jobcancel').onclick = () => { if (detail.jobs.length) showJobs(); else $('jobdialog').close(); };
$('jobform').onsubmit = (e) => {
  e.preventDefault();
  const type = $('jobtype').value, time = $('jobtime').value;
  const days = DAYS.map((_, i) => (dayBoxes.find((c) => c.value === String(i)).checked ? '1' : '0')).join('');
  const sched = { week: { type, time, days }, every: { type, minutes: Number($('jobevery').value) }, month: { type, day: Number($('jobday').value), time }, once: { type, at: new Date($('jobat').value).getTime() } }[type];
  const data = { id: editingJob?.id, kind: $('jobkind').value, title: $('jobname').value, sched, prompt: $('jobprompt').value,
    command: $('jobcommand').value, cwd: $('jobcwd').value, minutes: Number($('joblimit').value), read: $('jobread').value, notify: $('jobnotify').value, skill: $('jobskill').value };
  act(e.submitter, async () => {
    $('joberr').textContent = '';
    try { await api(at(current) + '/job', data); showJobs(); }
    catch (err) { $('joberr').textContent = err.message; }
  });
};

$('botname').oninput = () => { if (usesLetter()) letterIcon(); };
$('pickicon').onclick = () => $('iconfile').click();
$('noicon').onclick = () => { icon = null; letterIcon(); };
$('iconfile').onchange = async () => {
  const file = $('iconfile').files[0]; $('iconfile').value = '';
  if (!file) return;
  try {
    const img = await createImageBitmap(file);
    drawIcon(img, img.width, img.height); img.close();
    icon = $('boticon').toDataURL('image/png').split(',')[1]; $('boterr').textContent = '';
  } catch { $('boterr').textContent = 'この画像は読み込めませんでした。PNGかJPEGの画像を選んでください'; }
};
$('botcancel').onclick = () => $('botdialog').close();
$('botform').onsubmit = (e) => {
  e.preventDefault();
  const data = { name: $('botname').value, role: $('botrole').value, ai: $('botai').value, icon, project_id: Number($('botproject').value) || null, tools: botTools().filter((c) => c.checked && !c.disabled).map((c) => Number(c.value)), search: $('botsearch').checked && !$('botsearch').disabled, records: $('botrecords').checked && !$('botrecords').disabled };
  data.auto = $('botauto').checked && !$('botautobox').hidden ? { tool: Number($('botautotool').value), reviewer: $('botautoai').value, image: $('botautoimage').value } : null;
  if (data.auto && !editing?.auto && !confirm(`スケジュールで書いた記事が、あなたの確認なしで ${$('botautotool').selectedOptions[0].text} に公開されるようになります。自動投稿をオンにしますか？`)) return;
  act(e.submitter, async () => {
    try {
      const r = await api(editing ? `/bots/${editing.id}` : '/bots', data);
      $('botdialog').close();
      if (!editing) openRoom('b' + r.id);
    } catch (err) { $('boterr').textContent = err.message; }
  });
};
$('botremove').onclick = (e) => {
  if (!confirm(`「${editing.name}」をアンインストールしますか？ 一覧に表示されなくなり、スケジュールも停止します。`)) return;
  act(e.target, async () => { await api(`/bots/${editing.id}/remove`, {}); $('botdialog').close(); document.body.classList.remove('open'); lastBot = null; setRoom(null); });
};

// ---- 覚えたこと ----
const rulesOf = (w) => (rules || []).filter((r) => (w.project_id ? r.project_id === w.project_id : r.bot_id === w.bot_id));
const sendRule = (r, action, text) => api('/rules', { id: r.id, action, text });
const RSTATE = { waiting: '次からも守りますか？', saved: '覚えました', cancelled: 'キャンセルしました', removed: '覚えたことから削除しました' };
function ruleCard(r) {
  const d = el('div', 'propose rule ' + r.status), pid = r.status === 'saved' ? r.project_id : detail.bot ? detail.bot.project_id : detail.task.project_id, row = el('div', 'row');
  const now = (r.status === 'saved' && rules?.find((x) => x.id === r.id)) || r, name = projects.find((p) => p.id === pid)?.name;
  d.append(el('strong', '', RSTATE[r.status]), el('p', '', now.text));
  if (r.status === 'waiting' || r.status === 'saved') d.append(el('small', '', name ? `プロジェクト「${name}」のタスクとBotに、毎回伝わります` : 'このBotに、毎回伝わります'));
  const button = (text, cls, fn) => { const b = el('button', cls, text); b.onclick = fn; row.append(b); };
  if (r.status === 'waiting') {
    button('覚える', 'primary', (e) => act(e.target, () => sendRule(r, 'save')));
    button('直して覚える', '', () => editRule(r, 'save'));
    button('キャンセル', '', (e) => act(e.target, () => sendRule(r, 'cancel')));
  }
  if (r.status === 'saved') button('一覧を見る', '', () => openRules(pid ? { project_id: pid } : { bot_id: r.bot_id }));
  if (row.childElementCount) d.append(row);
  return d;
}
let ruleView = []; // 一覧に出している範囲。プロジェクトのBotは、Botの分とプロジェクトの分の両方
function openRules(...where) { ruleView = where; drawRules(); $('ruledialog').showModal(); }
function drawRules() {
  $('rulelist').replaceChildren(...ruleView.flatMap((w) => {
    const list = rulesOf(w), who = w.project_id ? `プロジェクト「${projects.find((p) => p.id === w.project_id)?.name ?? ''}」` : `Bot「${bots.find((b) => b.id === w.bot_id)?.name ?? ''}」`;
    if (!list.length && w !== ruleView[0]) return [];
    return [el('h3', '', who), ...(list.length ? list.map((r) => {
      const d = el('div', 'rulerow'), change = el('button', '', '編集'), del = el('button', '', '削除');
      change.onclick = () => editRule(r, 'edit');
      del.onclick = (e) => { if (confirm(`「${r.text}」を削除しますか？ 次からAIに伝わらなくなります。`)) act(e.target, async () => { await sendRule(r, 'remove'); await refresh(); drawRules(); }); };
      d.append(el('p', '', r.text), change, del); return d;
    }) : [el('p', 'none', 'まだありません')])];
  }));
}
let editingRule = null;
function editRule(r, action) {
  editingRule = { r, action };
  $('ruleedittitle').textContent = action === 'save' ? '直して覚える' : '覚えたことを編集'; $('rulesave').textContent = action === 'save' ? '覚える' : '保存';
  $('ruletext').value = r.text; $('ruleerr').textContent = '';
  $('ruleedit').showModal();
}
$('prules').onclick = () => openRules({ project_id: project });
$('botrules').onclick = () => openRules(...(editing.project_id ? [{ project_id: editing.project_id }] : []), { bot_id: editing.id });
$('ruleclose').onclick = () => $('ruledialog').close();
$('ruleeditclose').onclick = () => $('ruleedit').close();
$('ruleform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('ruleerr').textContent = '';
    try { await sendRule(editingRule.r, editingRule.action, $('ruletext').value); $('ruleedit').close(); }
    catch (err) { $('ruleerr').textContent = err.message; return; }
    await refresh(); if ($('ruledialog').open) drawRules();
  });
};

// ---- スキル ----
const picks = new Map(); // 部屋ごとに選んでいるスキル
const pickedSkill = () => skills.find((s) => s.id === picks.get(current));
// ---- 添付ファイル（Botとの会話だけ）----
const attaches = new Map(); // 部屋ごとの、まだ送っていないファイル
const MB = 1024 * 1024, sizeText = (n) => (n >= MB ? (n / MB).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
const canAttach = () => typeof current === 'string' && !!detail?.files; // 更新した直後、再起動するまでは出さない
const base64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });
// 画像は描き直して送る。大きさを抑え、撮影場所などの情報も残さない
async function shrink(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 1920 / Math.max(img.width, img.height)), c = el('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); img.close();
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)), t = el('canvas'), n = Math.min(c.width, c.height);
  t.width = t.height = 112; t.getContext('2d').drawImage(c, (c.width - n) / 2, (c.height - n) / 2, n, n, 0, 0, 112, 112);
  return { blob, thumb: t };
}
async function addFiles(files) {
  if (!files.length) return;
  if (!canAttach()) return toast('ファイルは、Botとの会話に添付できます');
  const room = current, list = attaches.get(room) || [];
  attaches.set(room, list);
  for (const file of files) {
    if (list.length >= 4) { toast('一度に送れるファイルは4つまでです', true); break; }
    const image = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
    const max = /\.pdf$/i.test(file.name) ? 15 : detail.files === true ? 10 : detail.files; // true = 再起動する前
    if (!image && file.size > max * MB) { toast(`「${file.name}」は大きすぎます。${max}MBまでです`, true); continue; }
    if (list.reduce((n, f) => n + f.size, image ? 0 : file.size) > Math.max(15, max) * MB) { toast(`ファイルが大きすぎます。合わせて${Math.max(15, max)}MBまでにしてください`, true); continue; }
    const f = { name: file.name || '画像.jpg', size: file.size, busy: true }; list.push(f); drawAttached();
    try {
      if (image) { const { blob, thumb } = await shrink(file); f.name = f.name.replace(/\.\w+$/, '') + '.jpg'; f.thumb = thumb; f.size = blob.size; f.data = await base64(blob); }
      else f.data = await base64(file);
      f.busy = false;
    } catch { list.splice(list.indexOf(f), 1); toast(`「${f.name}」を読み込めませんでした${image ? '。PNGかJPEGの画像を選んでください' : ''}`, true); }
    drawAttached();
  }
}
function drawAttached() {
  const list = (canAttach() && attaches.get(current)) || [];
  $('attach').hidden = !canAttach();
  $('attached').hidden = !list.length;
  $('attached').replaceChildren(...list.map((f) => {
    const d = el('div', 'file'), x = el('button', '', '×'); x.type = 'button'; x.setAttribute('aria-label', `${f.name}を外す`);
    x.onclick = () => { list.splice(list.indexOf(f), 1); drawAttached(); };
    d.append(f.thumb || el('span', 'ext', extOf(f.name)), el('span', 'fname', f.name), x); return d;
  }));
}
const extOf = (name) => (name.match(/\.(\w{1,5})$/)?.[1] || 'file').toUpperCase();
const fileUrl = (f) => `/api${at(current)}/file?id=${f.id}`;
function fileRow(files) {
  const row = el('div', 'filerow');
  row.append(...files.map((f) => {
    if (f.removed) return el('span', 'file gone', `${f.name}（削除済み）`);
    const b = el('button', f.kind === 'image' ? 'shot' + (f.made ? ' made' : '') : 'file'); b.type = 'button'; b.onclick = () => openFile(f);
    if (f.kind === 'image') { const i = el('img'); i.src = fileUrl(f); i.alt = f.name; b.append(i); }
    else b.append(el('span', 'ext', extOf(f.name)), el('span', 'fname', f.name), ...(f.cut ? [el('span', 'cut', '途中まで使用')] : []));
    return b;
  }));
  return row;
}
let shown = null;
function openFile(f) {
  shown = { f, room: current };
  $('filename').textContent = f.name; $('fileview').hidden = f.kind !== 'image';
  if (f.kind === 'image') { $('fileview').src = fileUrl(f); $('fileview').alt = f.name; }
  $('fileinfo').textContent = sizeText(f.size) + (f.cut ? '。長いため、AIには途中までを渡しています' : '') + (f.kept === 0 ? '。大きいため、元のファイルは保存していません' : ''); $('filesave').hidden = f.kept === 0;
  $('filedialog').showModal();
}
$('fileclose').onclick = () => $('filedialog').close();
$('filesave').onclick = () => { const a = el('a'); a.href = `/api${at(shown.room)}/file?id=${shown.f.id}&save`; a.download = shown.f.name; a.click(); };
$('filedrop').onclick = (e) => {
  if (!confirm(`「${shown.f.name}」をKageroから削除しますか？ 元に戻せません。次の返事から、AIにも渡さなくなります。`)) return;
  act(e.target, async () => { await api(at(shown.room) + '/dropfile', { id: shown.f.id }); $('filedialog').close(); });
};
$('attach').onclick = () => $('attachfile').click();
$('attachfile').onchange = async () => { const files = [...$('attachfile').files]; $('attachfile').value = ''; await addFiles(files); $('text').focus(); };
// Excelの表などは、文字と画像の両方が入っているので、文字を優先する
$('text').onpaste = (e) => { const d = e.clipboardData; if (!d.files.length || d.getData('text/plain')) return; e.preventDefault(); addFiles([...d.files]); };
// 画面のどこに落としても、Kageroの画面がファイルに切り替わらないようにする
const dragging = (e) => e.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', (e) => { if (!dragging(e)) return; e.preventDefault(); const on = canAttach() && $('room').contains(e.target); e.dataTransfer.dropEffect = on ? 'copy' : 'none'; $('room').classList.toggle('drop', on); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('room').classList.remove('drop'); });
document.addEventListener('drop', (e) => { if (!dragging(e)) return; e.preventDefault(); $('room').classList.remove('drop'); if ($('room').contains(e.target)) addFiles([...e.dataTransfer.files]); });

function drawPicked() { drawAttached(); const s = pickedSkill(); $('picked').hidden = !s; $('picked').firstElementChild.textContent = s ? 'スキル：' + s.name : ''; }
function fillSkills(id, wanted = $(id).value) { fill($(id), [option('', 'なし'), ...skills.map((s) => option(s.id, s.name))], String(wanted ?? '')); $(id).parentElement.hidden = !skills.length; }
function drawSkills() {
  $('skilllist').replaceChildren(...skills.map((s) => {
    const row = el('div', 'person'), box = el('div'), b = el('button', '', '編集'), used = jobs.filter((j) => j.skill_id === s.id).length;
    box.append(el('b', '', s.name), el('small', '', [s.hint, used && `スケジュール${used}件で使用中`].filter(Boolean).join(' ・ ') || '使う場面は未入力です'));
    b.setAttribute('aria-label', s.name + 'を編集'); b.onclick = () => openSkill(s);
    row.append(el('div', 'face', [...s.name][0]), box, b); return row;
  }));
  if (!skills.length) $('skilllist').append(el('p', 'none', 'まだありません。「＋ 追加」で作るか、うまくいった会話の「スキルにする」を押すと、AIが下書きを作ります。'));
}
// 「/」で開く一覧。日本語入力のままの「／」でも開く
let menu = [], menuAt = 0;
function closeMenu() { menu = []; $('skillmenu').hidden = true; $('skillmenu').replaceChildren(); }
function showMenu(word) {
  menu = skills.filter((s) => (s.name + s.hint).toLowerCase().includes(word.toLowerCase())); menuAt = 0;
  if (!menu.length && (word || skills.length)) return closeMenu();
  $('skillmenu').hidden = false;
  $('skillmenu').replaceChildren(...menu.map((s, i) => {
    const b = el('button'); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', i === 0);
    b.append(el('b', '', s.name)); if (s.hint) b.append(el('small', '', s.hint));
    b.onclick = () => choose(s); return b;
  }));
  if (!skills.length) { const b = el('button'); b.type = 'button'; b.append(el('b', '', '＋ スキルを追加'), el('small', '', 'まだありません。手順を書いておくと、ここから選べます')); b.onclick = () => { closeMenu(); openSkill(); }; $('skillmenu').append(b); }
}
const slashWord = () => $('text').value.match(/^[/／]([^\s/／]*)$/)?.[1];
function slashMenu() { const w = slashWord(); if (w === undefined) closeMenu(); else showMenu(w); }
function choose(s) {
  picks.set(current, s.id);
  if (slashWord() !== undefined) { $('text').value = ''; $('text').oninput(); }
  closeMenu(); drawPicked(); $('text').focus();
}
function menuKey(e) {
  if (e.isComposing || $('skillmenu').hidden) return false;
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return true; }
  if (!menu.length || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menu[menuAt]); return true; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
  e.preventDefault(); menuAt = (menuAt + (e.key === 'ArrowDown' ? 1 : -1) + menu.length) % menu.length;
  [...$('skillmenu').children].forEach((b, i) => { b.setAttribute('aria-selected', i === menuAt); if (i === menuAt) b.scrollIntoView({ block: 'nearest' }); });
  return true;
}
$('slash').onclick = () => { if ($('skillmenu').hidden) { showMenu(''); $('text').focus(); } else closeMenu(); };
$('unpick').onclick = () => { picks.delete(current); drawPicked(); $('text').focus(); };
let editingSkill = null, unsaved = false; // unsaved = AIの下書きを、まだ保存していない
function openSkill(s = null, draft = null) {
  const v = s || draft; editingSkill = s; unsaved = !!draft;
  $('skilltitle').textContent = s ? 'スキルを編集' : draft ? 'スキルの下書き' : 'スキルを追加';
  $('skillnote').textContent = draft ? 'AIが会話から作った下書きです。内容を確認し、必要なら直してから保存してください。' : s ? '保存すると、次に使うときから新しい手順になります。' : ''; $('skillnote').hidden = !draft && !s;
  $('skillname').value = v?.name || ''; $('skillhint').value = v?.hint || ''; $('skillbody').value = v?.body || '';
  $('skillerr').textContent = ''; $('skillremove').hidden = !s;
  $('skilldialog').showModal(); $('skillbody').scrollTop = 0; if (!v) $('skillname').focus();
}
$('addskill').onclick = () => openSkill();
const dropDraft = () => !unsaved || confirm('この下書きを破棄しますか？');
$('skillcancel').onclick = () => { if (dropDraft()) $('skilldialog').close(); };
$('skilldialog').oncancel = (e) => { if (!dropDraft()) e.preventDefault(); };
$('skillform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('skillerr').textContent = '';
    try { await api('/skills', { id: editingSkill?.id, name: $('skillname').value, hint: $('skillhint').value, body: $('skillbody').value }); $('skilldialog').close(); toast('スキルを保存しました'); }
    catch (err) { $('skillerr').textContent = err.message; }
  });
};
$('skillremove').onclick = (e) => {
  if (!confirm(`「${editingSkill.name}」を削除しますか？ 過去の会話には影響しません。`)) return;
  act(e.target, async () => { try { await api('/skills/remove', { id: editingSkill.id }); $('skilldialog').close(); } catch (err) { $('skillerr').textContent = err.message; } });
};
// 会話から下書きを作る。待っている間は、同じボタンで中止できる
const making = new Map();
function draftButton() {
  const room = current, b = el('button', 'copy', making.has(room) ? '下書きを作成中… 中止' : 'スキルにする');
  b.onclick = async () => {
    if (making.has(room)) return making.get(room).abort();
    const stop = new AbortController(); making.set(room, stop); drawRoom();
    try { const d = await api(at(room) + '/skill', {}, stop.signal); if ($('skilldialog').open) await new Promise((r) => $('skilldialog').addEventListener('close', r, { once: true })); openSkill(null, d); }
    catch (err) { toast(err.name === 'AbortError' ? '下書きの作成を中止しました' : err.message, err.name !== 'AbortError'); }
    finally { making.delete(room); drawRoom(); }
  };
  return b;
}

// ---- 外部ツール ----
function drawTools() {
  $('addtool').hidden = !devices.local;
  $('tools').replaceChildren(...tools.map((t) => {
    const row = el('div', 'person'), box = el('div'), users = bots.filter((b) => JSON.parse(b.tools).includes(t.id)).map((b) => b.name);
    box.append(el('b', '', t.name), el('small', '', `${toolInfo(t)} ・ ${users.length ? '使用中のBot: ' + users.join('、') : '使用中のBotはありません'}`));
    row.append(el('div', 'face ' + t.kind, TOOL[t.kind].mark), box);
    if (t.kind === 'comfy' && devices.local && t.models?.length) {
      const l = el('label', 'toolmodel', 'モデル'), s = el('select');
      fill(s, [...(t.models.includes(t.model) ? [] : [option('', '選択してください')]), ...t.models.map((m) => option(m, m.replace(/\.\w+$/, '')))], t.models.includes(t.model) ? t.model : '');
      s.onchange = () => { if (s.value) act(s, async () => { await api('/tools/model', { model: s.value }); toast('モデルを変更しました'); }); };
      l.append(s); box.append(l);
    }
    if (devices.local) {
      const b = el('button', '', '切断');
      b.onclick = () => { if (confirm(t.kind === 'comfy' ? 'ComfyUIを切断しますか？ Kageroから画像を作れなくなります。ComfyUIには影響しません。' : `「${t.name}」を切断しますか？ 保存したパスワードやトークンを削除し、確認待ちの内容はキャンセルされます。${TOOL[t.kind].gone}`)) act(b, () => api('/tools/remove', { id: t.id })); };
      row.append(b);
    }
    return row;
  }));
  if (!tools.length) $('tools').append(el('p', 'none', devices.local ? 'まだありません' : 'まだありません。PCの画面から追加できます'));
}
$('turl').oninput = () => {
  let u = null; try { const v = $('turl').value.trim(); u = new URL(/^[a-z]+:\/\//i.test(v) ? v : 'https://' + v); } catch { /* 入力の途中 */ }
  const ok = u?.protocol === 'https:' && u.hostname.includes('.');
  $('tmake').hidden = !ok; $('tmakenote').hidden = ok;
  if (ok) $('tmake').href = u.origin + u.pathname.replace(/\/(wp-admin|wp-login\.php)(\/.*)?$/, '').replace(/\/*$/, '/') + 'wp-admin/authorize-application.php?app_name=Kagero';
};
let toolKind = '';
function pickTool(kind) {
  const k = TOOL[kind]; toolKind = kind;
  $('toolpick').hidden = !!k; $('toolform').hidden = !k;
  if (!k) return;
  $('toolform').reset(); $('terr').textContent = '';
  $('ttitle').textContent = k.name + 'を追加'; $('tabout').textContent = k.about; $('tpasslabel').textContent = k.pass || ''; $('tname').value = k.first;
  $('comfyfields').hidden = kind !== 'comfy'; $('tnamebox').hidden = $('tpassbox').hidden = $('tsafe').hidden = kind === 'comfy';
  $('wpfields').hidden = $('wpnote').hidden = kind !== 'wordpress'; 
  for (const o of document.querySelectorAll('[data-steps]')) o.hidden = o.dataset.steps !== kind;
  $('turl').oninput(); $(kind === 'comfy' ? 'tdir' : 'tname').select();
}
$('toolkinds').append(...Object.entries(TOOL).map(([kind, k]) => {
  const row = el('div', 'person'), box = el('div'), b = el('button', '', '追加');
  box.append(el('b', '', k.name), el('small', '', k.what)); b.setAttribute('aria-label', k.name + 'を追加'); b.onclick = () => pickTool(kind);
  row.dataset.kind = kind; row.append(el('div', 'face ' + kind, k.mark), box, b); return row;
}));
$('addtool').onclick = () => {
  pickTool(''); $('tooldialog').showModal();
  const row = $('toolkinds').querySelector('[data-kind=comfy]'); row.hidden = true; // 開き直す前の古いKageroでは、出さない
  api('/pictures').then((r) => { row.hidden = !r.tool; }, () => {});
};
$('tdirpick').onclick = (e) => act(e.target, async () => { const { path } = await api('/folders/pick', {}); if (path) $('tdir').value = path; });
$('tback').onclick = () => pickTool('');
for (const b of document.querySelectorAll('[data-toolclose]')) b.onclick = () => $('tooldialog').close();
$('tooldialog').onclose = () => { $('tpass').value = ''; };
$('toolform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('terr').textContent = '';
    try {
      const r = await api('/tools', { kind: toolKind, name: $('tname').value, url: $('turl').value, login: $('tlogin').value, password: $('tpass').value, dir: $('tdir').value });
      $('tooldialog').close(); toast(r.note || '接続しました。Botの「設定」で選択すると使えます');
    } catch (err) { $('terr').textContent = err.message; }
  });
};

// ---- 設定 ----
for (const i of document.querySelectorAll('.choice input')) { i.checked = look[i.name] === i.value; i.onchange = () => setLook(i.name, i.value); }
async function loadSettings() {
  $('pcsettings').hidden = !devices.local;
  if (!devices.local) return;
  try {
    const { startup, backup, notify, release } = await api('/settings');
    $('notify').hidden = !notify; if (notify) drawNotify(notify);
    $('autostart').checked = startup.on; $('autostart').disabled = !!startup.why; $('startnote').textContent = startup.why;
    $('version').textContent = release?.version ?? ''; $('release').hidden = !release?.zip;
    if (release?.zip) { $('releaseon').checked = release.on; $('releasecheck').disabled = !release.on; $('releasenote').textContent = !release.on ? '' : release.latest ? `Kagero ${release.latest}が公開されています` : release.at ? `${when(release.at)}に確認しました。最新版を使っています` : 'まだ確認していません'; }
    $('backdir').value = backup.dir;
    $('backlast').textContent = backup.last ? `前回のバックアップ: ${when(backup.last)}（保存先に${backup.count}件）` : 'バックアップはまだありません';
    $('backnote').textContent = backup.missing ? '保存先のフォルダが見つかりません。ドライブが接続されているか確認してください。'
      : backup.same ? 'Kageroと同じドライブに保存されます。故障に備えるには、別のドライブを選択してください。' : '';
  } catch (e) { toast(e.message, true); }
}
function drawNotify({ services, topics }) {
  for (const f of document.querySelectorAll('.svc')) {
    const s = services[f.dataset.svc], state = f.querySelector('.svcstate');
    state.textContent = s.error || (s.on ? '接続済み' : '未接続'); state.classList.toggle('err', !!s.error);
    f.querySelector('.svcoff').hidden = s.on; f.querySelector('.svcon').hidden = !s.on;
  }
  $('topics').hidden = !Object.values(services).some((s) => s.on);
  for (const i of document.querySelectorAll('#topics input')) i.checked = topics[i.name];
}
for (const f of document.querySelectorAll('.svc')) {
  const kind = f.dataset.svc, name = f.querySelector('h3').textContent, box = f.querySelector('input');
  f.onsubmit = (e) => { e.preventDefault(); act(e.submitter, async () => { await api('/settings/notify', { kind, url: box.value }); box.value = ''; toast(`${name}と接続しました。チャンネルに届いたメッセージを確認してください`); await loadSettings(); }); };
  f.querySelector('[data-n=test]').onclick = (e) => act(e.target, async () => { await api('/settings/notify/test', { kind }); toast(`${name}に送信しました`); }).finally(loadSettings);
  f.querySelector('[data-n=off]').onclick = (e) => { if (confirm(`${name}を切断しますか？ お知らせは届かなくなります。`)) act(e.target, async () => { await api('/settings/notify/off', { kind }); toast(`${name}を切断しました`); await loadSettings(); }); };
}
for (const i of document.querySelectorAll('#topics input')) i.onchange = () => act(i, () => api('/settings/notify/topic', { topic: i.name, on: i.checked })).finally(loadSettings);
$('autostart').onchange = (e) => act(e.target, async () => {
  const on = e.target.checked; await api('/settings/startup', { on }); toast(on ? '自動起動をオンにしました' : '自動起動をオフにしました');
}).finally(loadSettings);
$('releaseon').onchange = (e) => act(e.target, async () => { const on = e.target.checked; await api('/settings/release', { on }); toast(on ? '最新版のお知らせをオンにしました' : '最新版のお知らせをオフにしました'); }).finally(loadSettings);
$('releasecheck').onclick = (e) => act(e.target, async () => { const r = await api('/settings/release/check', {}); toast(r.latest ? `Kagero ${r.latest}が公開されています` : '最新版を使っています'); }).finally(loadSettings);
$('backup').onclick = (e) => act(e.target, async () => { const r = await api('/settings/backup', {}); toast(`バックアップを作成しました\n${r.name}`); await loadSettings(); });
$('openbackup').onclick = (e) => act(e.target, () => api('/settings/open', { what: 'backup' }));
$('opendata').onclick = (e) => act(e.target, () => api('/settings/open', { what: 'data' }));
const saveBackDir = async (path) => { await api('/settings/folder', { path }); toast('保存先を変更しました'); await loadSettings(); };
$('backform').onsubmit = (e) => { e.preventDefault(); act(e.submitter, () => saveBackDir($('backdir').value)); };
$('backpick').onclick = (e) => act(e.target, async () => { const { path } = await api('/folders/pick', {}); if (path) await saveBackDir(path); });

// ---- スマホ連携 ----
function drawDevices() {
  const wait = devices.local ? devices.list.filter((d) => !d.allowed).length : 0;
  $('devbadge').hidden = !wait; $('devbadge').textContent = wait;
  $('devices').replaceChildren(...devices.list.map((d) => {
    const row = el('div', 'person'), box = el('div');
    box.append(el('b', '', d.name), el('small', '', `${d.allowed ? '接続済み' : '未接続'}${d.os ? ' ・ ' + d.os : ''} ・ 最初の接続 ${when(d.created_at)}`));
    row.append(el('div', 'face', [...d.name][0]), box);
    if (devices.local) {
      const b = el('button', d.allowed ? '' : 'primary', d.allowed ? '切断' : '接続');
      b.onclick = () => { if (confirm(d.allowed ? `「${d.name}」を切断しますか？ この端末からKageroを開けなくなります。` : `「${d.name}」を接続しますか？ この端末から、タスクの依頼やOKもできるようになります。`)) act(b, () => api('/devices', { id: d.id, allowed: !d.allowed })); };
      row.append(b);
    }
    return row;
  }));
  if (!devices.list.length) $('devices').append(el('p', 'none', 'まだありません。スマホでKageroを開くと、ここに表示されます'));
}

// ---- メンバータブ ----
let engines = null;
async function loadEngines() {
  try { engines = await api('/engines'); drawMembers(); } catch (e) { toast(e.message, true); }
}
const gb = (n) => (n / 1e9).toFixed(1) + 'GB';
function drawMembers() {
  if (!engines) { $('localstate').textContent = '確認中…'; return; }
  const row = (m) => {
    const d = el('div', 'person'), box = el('div'), base = m.base;
    const roles = [m.make && '作成', m.check && 'レビュー', m.chat && '会話'].filter(Boolean).join('・');
    const v = engines.versions[base], found = engines.local?.some((x) => x.model === (m.model || engines.localMain));
    const state = m.local ? (found ? m.model || engines.localMain : 'モデルが見つかりません') : v == null ? 'このPCに見つかりません' : `このPCに入っています${v ? `（${v}）` : ''}${m.model ? ' ・ ' + m.model : ''}`;
    box.append(el('b', '', m.name), el('small', '', `${roles} ・ ${state}`));
    d.append(memberFace(m.id), box);
    if (m.custom) {
      const b = el('button', '', 'アンインストール');
      b.onclick = () => { if (confirm(`「${m.name}」をアンインストールしますか？ メンバーから外れます。モデルやアプリ本体は、このPCに残ります。`)) act(b, () => api('/members/remove', { id: m.id })); };
      d.append(b);
    }
    return d;
  };
  const now = members.filter((m) => !m.removed);
  $('cloud').replaceChildren(...now.filter((m) => !m.local).map(row));
  $('local').replaceChildren(...now.filter((m) => m.local).map(row));
  $('localstate').textContent = engines.local ? `Ollamaが動いています。モデルが${engines.local.length}個入っています。使っても、契約プランの利用枠は減りません。` : 'Ollamaにつながりません。起動すると、ここに一覧が出ます。';
  $('models').replaceChildren(...(engines.local || []).map((x) => {
    const d = el('div', 'model'), box = el('div'), used = now.find((m) => m.local && (m.model || engines.localMain) === x.model);
    box.append(el('b', '', x.model), el('small', '', [gb(x.size), x.params, x.loaded && 'メモリに読み込み済み'].filter(Boolean).join(' ・ ')));
    const b = el('button', '', 'インストール');
    b.onclick = () => openMemberDialog('gemma', x.model);
    d.append(box, used ? el('span', 'st working', '参加中：' + used.name) : x.talks ? b : el('span', 'st', '会話には使えません'));
    return d;
  }));
}
async function loadModels(wanted) {
  const base = $('mbase').value;
  $('merr').textContent = ''; $('msave').disabled = true;
  $('mmodel').replaceChildren(option('', '確認中…'));
  $('mcheckrow').hidden = !member(base)?.check; $('mcheck').checked = false;
  $('mchecknote').textContent = base === 'gemma' ? '小さいモデルは間違いを見逃しやすいため、会話のみの使用をおすすめします' : '';
  try {
    const list = await api('/models?base=' + base);
    if (base !== $('mbase').value) return;
    fill($('mmodel'), list.map((m) => option(m, m)), wanted ?? list[0]);
    $('msave').disabled = false; $('mmodel').onchange();
  } catch (e) { $('mmodel').replaceChildren(); $('merr').textContent = e.message; }
}
function openMemberDialog(base, model) { $('mbase').value = base; $('mname').value = ''; $('memberdialog').showModal(); loadModels(model); }
$('addmember').onclick = () => openMemberDialog('gemma');
$('mbase').onchange = () => { $('mname').value = ''; loadModels(); };
let autoName = '';
$('mmodel').onchange = () => { // 名前を自分で書いていなければ、モデル名から付ける
  if ($('mname').value && $('mname').value !== autoName) return;
  const m = $('mmodel').value.split('/').pop().replace(/(-gguf)?:(latest|q\d\w*)$/i, '');
  autoName = ($('mbase').value === 'claude' ? 'Claude ' + m[0].toUpperCase() + m.slice(1) : m).slice(0, 30);
  $('mname').value = autoName;
};
$('mcancel').onclick = () => $('memberdialog').close();
$('memberform').onsubmit = (e) => {
  e.preventDefault();
  act(e.submitter, async () => {
    $('merr').textContent = '';
    $('mtry').textContent = $('mbase').value === 'gemma' ? '動作を確認しています。大きいモデルは1分ほどかかります…' : '';
    try {
      await api('/members', { base: $('mbase').value, model: $('mmodel').value, name: $('mname').value, check: $('mcheck').checked });
      $('memberdialog').close();
    } catch (err) { $('merr').textContent = err.message; }
    $('mtry').textContent = '';
  });
};

// ---- Kageroの更新 ----
let news = null, seen = null, told = '', renewing = false; // seen = この画面を開いたときの版
const KEEP = 'kagero-update'; // 読み込み直しても残すもの
const unsent = () => [...attaches.values()].some((l) => l.length);
const typing = () => document.querySelector('dialog[open]:not(#updatedialog)') || unsent();
const SITE = 'https://kageroai.com/#start'; // 最新版をダウンロードするページ
const stalePage = () => !!news?.page && news.page !== seen?.page;
function reload(note = '') {
  drafts.set(current, $('text').value);
  try { sessionStorage.setItem(KEEP, JSON.stringify({ note, tab, current, project, drafts: [...drafts].filter(([, t]) => t) })); } catch { /* 残せないだけ */ }
  location.reload();
}
function drawUpdate(n) {
  if (!n?.boot) return;
  news = n; seen ??= n;
  const again = n.boot !== seen.boot;
  if (again && renewing && !typing()) return reload('Kageroを更新しました');
  // スマホでは押せないので、画面だけ新しくなったら、見ていない間に読み込み直す
  if (!devices.local && stalePage() && !n.ready && document.hidden && !typing()) return reload();
  const show = devices.local && (n.ready || n.phase || stalePage() || n.latest), b = $('update'), download = !n.ready && !n.phase && !stalePage(); // download = サイトに最新版がある
  const words = { checking: '確認中', waiting: '待機中', restarting: '更新中' }[n.phase] || '更新';
  b.hidden = !show; b.querySelector('span').textContent = words;
  if (show && !n.phase && told !== n.page + n.ready + n.latest) { told = n.page + n.ready + n.latest; if (!renewing) toast(download ? `Kagero ${n.latest}が公開されました。「更新」から入れ替え方を確認できます` : 'Kageroの最新版があります。「更新」を押すと切り替えられます'); }
  if (!show) { $('updatedialog').close(); return; }
  const lines = download ? [`Kagero ${n.latest}が公開されています。今のバージョンは${n.version}です。`, '1. ダウンロードページから、最新版のZIPをダウンロードして展開します。', '2. 右下の通知領域のアイコンを右クリックして、Kageroを「終了」します。', '3. 展開した中身を、今のKageroのフォルダに上書きして、開き直します。会話や設定は残ります。'] : n.phase === 'checking' ? ['最新版が動くか、確認しています…'] : n.phase === 'waiting' ? ['実行中の作業が終わったら更新します。', 'この画面を閉じて、そのまま使い続けられます。']
    : n.phase === 'restarting' ? ['Kageroを起動し直しています…'] : n.ready === 'manual' ? ['最新版があります。', '今の起動方法では、ここから更新できません。Kageroを終了し、開き直してください。']
    : n.ready ? ['最新版があります。更新すると、Kageroが自動で起動し直します。書きかけの文章は残ります。', ...(n.busy ? ['実行中の作業があるため、終わるのを待ってから更新します。'] : []), ...(terms.length ? ['開いているターミナルは閉じます。'] : [])]
    : ['画面の最新版があります。更新すると、画面を読み込み直します。書きかけの文章は残ります。'];
  if (!n.phase && !download && unsent()) lines.push('まだ送っていない添付ファイルは残りません。先に送るか、更新の後に付け直してください。');
  $('updatetext').replaceChildren(...(n.error ? [el('p', 'err', n.error)] : []), ...lines.map((t) => el('p', '', t)));
  $('updatego').textContent = download ? 'ダウンロードページを開く' : '更新'; $('updatego').dataset.site = download ? '1' : '';
  $('updatego').hidden = !!n.phase || n.ready === 'manual'; $('updatestop').hidden = !['checking', 'waiting'].includes(n.phase);
}
$('update').onclick = () => $('updatedialog').showModal();
$('updateclose').onclick = () => $('updatedialog').close();
$('updatego').onclick = (e) => { if (e.target.dataset.site) { window.open(SITE, '_blank', 'noopener'); return; } if (!news.ready) return reload(); act(e.target, async () => { renewing = true; try { await api('/update', { on: true }); } catch (err) { renewing = false; throw err; } }); };
$('updatestop').onclick = (e) => act(e.target, async () => { await api('/update', { on: false }); renewing = false; });
try { // 更新の前に開いていた所へ戻る
  const k = JSON.parse(sessionStorage.getItem(KEEP)); sessionStorage.removeItem(KEEP);
  if (k) {
    for (const [id, t] of k.drafts) drafts.set(id, t);
    tab = k.tab; project = k.project; if (k.current != null) { setRoom(k.current); document.body.classList.toggle('open', narrow.matches); }
    if (k.note) toast(k.note);
  }
} catch { /* 最初の画面から始めるだけ */ }

document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
const events = new EventSource('/api/events');
events.addEventListener('term', (e) => { const id = Number(e.data); if (outs.has(id) || nowTerm()?.id === id) loadOut(id); });
events.onopen = () => { outs.clear(); sync(); }; events.onmessage = sync;
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
draw();
