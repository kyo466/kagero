// NotionのMCPサーバー（標準入出力で話す）。できるのは、許可されたページを読むことと、新しいページを作ることだけ。
// 上書き・削除・共有の道具は、はじめから持たせない。トークンは環境変数 NOTION_TOKEN で受け取る
import { isMain, serve, Shown } from './mcpserver.js';

const { NOTION_TOKEN = '', KAGERO_NOTION_API } = process.env;
const API = /^http:\/\/127\.0\.0\.1:\d+$/.test(KAGERO_NOTION_API || '') ? KAGERO_NOTION_API : 'https://api.notion.com'; // 差し替えは、このPCの中の試験だけ
const VERSION = '2026-12-01';

async function notion(path, { query = [], data } = {}) {
  if (!/^[\x21-\x7e]+$/.test(NOTION_TOKEN)) throw new Shown('Notionに接続できませんでした。APIトークンを確認してください');
  const url = new URL(API + '/v1' + path);
  for (const [k, v] of query) url.searchParams.append(k, v);
  const making = path === '/pages';
  let r;
  try {
    r = await fetch(url, { method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(making ? 60_000 : 20_000),
      headers: { authorization: 'Bearer ' + NOTION_TOKEN, 'notion-version': VERSION, ...(data && { 'content-type': 'application/json' }) }, body: data && JSON.stringify(data) });
  } catch { throw new Shown(making ? 'Notionから応答がありませんでした。作成されている可能性もあるため、Notionの画面で確認してください' : 'Notionに接続できません。インターネット接続を確認してください'); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) throw new Shown('Notionに接続できませんでした。APIトークンを確認してください');
  if (r.status === 403) throw new Shown('Notionに拒否されました。接続（Connection）の設定で、コンテンツの読み取りと挿入が許可されているか確認してください');
  if (r.status === 404) throw new Shown('ページが見つかりません。Notionで、そのページへのアクセスが許可されているか確認してください');
  if (r.status === 429) throw new Shown('Notionの利用回数の上限に達しました。少し待ってから、もう一度お試しください');
  if (!r.ok || !j) throw new Shown(`Notionがエラーを返しました（${r.status}）${typeof j?.message === 'string' ? '\n' + j.message.slice(0, 200) : ''}`);
  return j;
}

export function uuid(v) {
  const m = String(v ?? '').split('?')[0].match(/([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})\/?$/i);
  if (!m) throw new Shown('ページのIDが正しくありません。検索で出たIDを使ってください');
  return m.slice(1).join('-').toLowerCase();
}
const words = (rich) => (rich || []).map((t) => t.plain_text ?? '').join('');
const titleOf = (o) => (o.object === 'data_source' ? words(o.title) : words(Object.values(o.properties || {}).find((p) => p.type === 'title')?.title)) || '（無題）';
const row = (o) => `${o.object === 'data_source' ? 'データベース' : 'ページ'} ／ ${titleOf(o)} ／ ID ${o.id} ／ 更新 ${String(o.last_edited_time || '').slice(0, 10)}`;
// データベースの項目を、短い文字にする
function value(p) {
  const v = p?.[p?.type];
  if (v == null) return '';
  switch (p.type) {
    case 'title': case 'rich_text': return words(v);
    case 'select': case 'status': return v.name || '';
    case 'multi_select': return v.map((x) => x.name).join('・');
    case 'date': return v.end ? `${v.start}〜${v.end}` : v.start;
    case 'checkbox': return v ? 'はい' : 'いいえ';
    case 'people': return v.map((x) => x.name || '').filter(Boolean).join('・');
    case 'number': case 'url': case 'email': case 'phone_number': case 'created_time': case 'last_edited_time': return String(v);
    case 'formula': return String(v[v.type] ?? '');
    default: return '';
  }
}

// AIが書いた文を、Notionの書き方に合わせる。タグは文字として扱い（既存ページの参照や通知をさせない）、外の画像は埋め込まずリンクにする
export function markdown(text) {
  const out = [];
  let fence = false, last = '';
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    if (fence) { out.push(line); if (line === '```') { fence = false; last = 'code'; } continue; }
    if (/^```[\w-]*$/.test(line)) { if (out.length) out.push(''); out.push(line); fence = true; continue; }
    if (!line.trim()) { if (out.length && out.at(-1) !== '') out.push(''); last = ''; continue; }
    const s = line.replace(/</g, '&lt;').replace(/!\[/g, '['), kind = /^#{1,4} /.test(s) ? 'head' : /^\s*([-*]|\d+\.) /.test(s) ? 'list' : /^\|/.test(s) ? 'table' : /^> /.test(s) ? 'quote' : /^-{3,}$/.test(s) ? 'rule' : 'text';
    if (kind === 'text' && last === 'text') { out[out.length - 1] += '<br />' + s; continue; }
    if (last && (kind !== last || ['head', 'rule'].includes(kind))) out.push('');
    out.push(s); last = kind;
  }
  if (fence) out.push('```');
  return out.join('\n').trim();
}

const parentOf = async (id) => {
  const u = uuid(id);
  try { return await notion(`/pages/${u}`); }
  catch (e) { if (!/見つかりません/.test(e.message)) throw e; return notion(`/data_sources/${u}`); }
};
const TOOLS = {
  search_pages: {
    description: 'ページとデータベースを題名で探す。言葉を空にすると、許可されているものを新しい順に出す。本文の中の言葉では探せない。',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: '題名に含まれる言葉' }, count: { type: 'integer', minimum: 1, maximum: 50 } } },
    annotations: { readOnlyHint: true },
    async run({ query = '', count = 20 }) {
      const r = await notion('/search', { data: { ...(query && { query: String(query).slice(0, 100) }), page_size: Math.min(50, Math.max(1, Number(count) || 20)), sort: { direction: 'descending', timestamp: 'last_edited_time' } } });
      return r.results.map(row).join('\n') + (r.has_more ? '\n…（ほかにもあります。言葉を絞ってください）' : '') || '見つかりませんでした。Notionで、ページへのアクセスが許可されていない可能性もあります';
    },
  },
  read_page: {
    description: 'ページを1つ、本文まで読む。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'ページのIDかURL' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
    async run({ id }) {
      const u = uuid(id), [p, m] = await Promise.all([notion(`/pages/${u}`), notion(`/pages/${u}/markdown`, { query: [['markdown_version', 'v2']] })]);
      const body = String(m.markdown || '');
      return `${row(p)}\n\n${body.slice(0, 30_000) || '（本文はありません）'}${body.length > 30_000 || m.truncated ? '\n…（長いため、以降は省略しています）' : ''}`;
    },
  },
  read_database: {
    description: 'データベースの行を、項目の値つきで新しい順に読む（1回に30行まで）。',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'データベースのID' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
    async run({ id }) {
      const u = uuid(id), d = await notion(`/data_sources/${u}`), names = Object.entries(d.properties).sort((a, b) => (b[1].type === 'title') - (a[1].type === 'title')).slice(0, 12).map(([n]) => n);
      const r = await notion(`/data_sources/${u}/query`, { query: names.map((n) => ['filter_properties', n]), data: { page_size: 30, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] } });
      const rows = r.results.filter((p) => p.object === 'page').map((p) => `- ID ${p.id} ／ ` + names.map((n) => [n, value(p.properties?.[n])]).filter(([, v]) => v).map(([n, v]) => `${n}: ${v.slice(0, 200)}`).join(' ／ '));
      return `${row(d)}\n項目: ${names.join('、')}\n\n${rows.join('\n') || '（行はありません）'}${r.has_more ? '\n…（ほかにも行があります）' : ''}`;
    },
  },
  create_page: {
    description: '新しいページを、選んだページかデータベースの中に作る。今あるページは変えられない。',
    inputSchema: { type: 'object', properties: { parent_id: { type: 'string', description: '作る場所。検索で出たページかデータベースのID' }, title: { type: 'string', description: 'ページの題名' }, body: { type: 'string', description: '本文（Markdown）。見出しは「## 」、箇条書きは「- 」、やることは「- [ ] 」。タグと画像は使えない。題名は入れない' } }, required: ['parent_id', 'title', 'body'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async run({ parent_id, title, body }) {
      const p = await parentOf(parent_id), db = p.object === 'data_source';
      const key = db ? Object.entries(p.properties).find(([, v]) => v.type === 'title')?.[0] : 'title';
      const r = await notion('/pages', { data: { parent: db ? { type: 'data_source_id', data_source_id: p.id } : { type: 'page_id', page_id: p.id },
        properties: { [key]: { title: [{ type: 'text', text: { content: String(title) } }] } }, markdown_version: 'v2', markdown: markdown(String(body)) } });
      return { text: `ページを作成しました（ID ${r.id}）`, link: String(r.url || '') };
    },
  },
  // 次の2つは、Kageroだけが使う
  resolve_parent: {
    description: '作る場所の本当の名前を調べる。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    async run({ id }) { const p = await parentOf(id); return JSON.stringify({ id: p.id, name: titleOf(p) }); },
  },
  check_login: {
    description: '接続できるか確かめる。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    async run() {
      const [me, s] = await Promise.all([notion('/users/me'), notion('/search', { data: { page_size: 1 } })]);
      return JSON.stringify({ who: me.bot?.workspace_name || me.name || 'Notion', note: s.results.length ? '' : '接続できましたが、読めるページがまだありません。Notionで、使いたいページへのアクセスを許可してください' });
    },
  },
};
if (isMain(import.meta)) serve('kagero-notion', TOOLS);
