// WordPressのMCPサーバー（標準入出力で話す）。できるのは、記事を読むこと、新しい記事と画像を作ること、公開した記事を下書きに戻すことだけ。
// 公開（publish_post）と画像、下書きに戻す操作は、依頼主がボタンを押したときと、依頼主がオンにした自動投稿のときに、Kageroだけが使い、AIには見せない。本文の上書き・削除の道具は、はじめから持たせない。接続先は環境変数 WP_URL / WP_USER / WP_PASS で受け取る
import { isMain, serve, Shown } from './mcpserver.js';

const { WP_URL = '', WP_USER = '', WP_PASS = '' } = process.env;

// サーバーがログイン情報を捨てていると、WordPressは「ログインしていない人」として返事をする。パスワードの間違いなら、別のコード（incorrect_password など）になる
const anonymous = (status, j) => (status === 401 && /^rest_/.test(j?.code)) || (status === 400 && j?.data?.details?.status?.data?.status === 401);
const LOST = 'ブログのサーバーが、ログイン情報をWordPressに渡していません。パスワードの間違いではなさそうです。\n直し方: WordPressの「設定」→「パーマリンク」で「投稿名」を選び、「変更を保存」を押してから、もう一度お試しください（すでに「投稿名」なら、そのまま保存します）。記事のURLの形が変わります。';
async function wp(route, query = {}, data, more = {}) {
  const url = new URL(WP_URL);
  url.search = new URLSearchParams({ rest_route: '/wp/v2' + route, ...query });
  let r;
  try {
    r = await fetch(url, { method: data ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(data ? 60_000 : 20_000),
      headers: { authorization: 'Basic ' + Buffer.from(`${WP_USER}:${WP_PASS}`).toString('base64'), 'user-agent': 'Kagero', ...(data && { 'content-type': 'application/json' }), ...more },
      body: Buffer.isBuffer(data) ? data : data && JSON.stringify(data) });
  } catch { throw new Shown(data ? 'WordPressから応答がありませんでした。保存されている可能性もあるため、WordPressの記事一覧を確認してください' : 'WordPressに接続できません。URLとインターネット接続を確認してください'); }
  if (r.status >= 300 && r.status < 400) { // 転送先へ、パスワードを勝手に送らない
    let to = ''; try { to = new URL(r.headers.get('location'), url).origin; } catch { /* 転送先が読めない */ }
    throw new Shown(`別のURLへ転送されました。URLを修正してください${to ? `（転送先: ${to}）` : ''}`);
  }
  const j = await r.json().catch(() => null);
  if (anonymous(r.status, j)) throw new Shown(LOST);
  if (r.status === 401) throw new Shown('ログインできませんでした。ユーザー名とアプリケーションパスワードを確認してください（ログイン用のパスワードは使えません）');
  if (j?.code === 'rest_cannot_publish') throw new Shown('このユーザーには、記事を公開する権限がありません。WordPressで権限を「投稿者」以上にするか、下書きに保存してください');
  if (r.status === 403) throw new Shown('WordPressに拒否されました。ユーザーの権限か、サーバーの「REST API」「WAF」の設定を確認してください');
  if (!r.ok || j == null) throw new Shown(`WordPressがエラーを返しました（${r.status}）${typeof j?.message === 'string' ? '\n' + j.message.slice(0, 200) : ''}`);
  return j;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => esc(s)
  .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
  .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
// 見出し・箇条書き・段落だけの簡単な書き方を、WordPressのブロックにする。HTMLは文字として扱う
export function blocks(text) {
  const out = [];
  let para = [], list = null;
  const flush = () => {
    if (para.length) out.push(`<!-- wp:paragraph -->\n<p>${para.map(inline).join('<br>')}</p>\n<!-- /wp:paragraph -->`);
    if (list) {
      const tag = list.ordered ? 'ol' : 'ul';
      out.push(`<!-- wp:list${list.ordered ? ' {"ordered":true}' : ''} -->\n<${tag} class="wp-block-list">${list.items.map((i) => `<!-- wp:list-item -->\n<li>${inline(i)}</li>\n<!-- /wp:list-item -->`).join('\n')}</${tag}>\n<!-- /wp:list -->`);
    }
    para = []; list = null;
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim(), head = line.match(/^(#{1,4})\s+(.+)$/), item = line.match(/^(?:([-*・])|\d+[.)])\s*(?=\S)(.+)$/);
    if (!line) flush();
    else if (head) {
      flush();
      const n = Math.max(2, head[1].length); // 1番大きい見出しは、記事の題名に使われる
      out.push(`<!-- wp:heading${n === 2 ? '' : ` {"level":${n}}`} -->\n<h${n} class="wp-block-heading">${inline(head[2])}</h${n}>\n<!-- /wp:heading -->`);
    } else if (item && !/^\*\*/.test(line) && !/^\d+[.)]\d/.test(line)) {
      const ordered = !item[1];
      if (para.length || (list && list.ordered !== ordered)) flush();
      (list ??= { ordered, items: [] }).items.push(item[2]);
    } else { if (list) flush(); para.push(line); }
  }
  flush();
  return out.join('\n\n');
}

const NAMES = { publish: '公開', draft: '下書き', future: '予約', pending: 'レビュー待ち', private: '非公開' };
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
const plain = (h) => String(h ?? '').replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|h\d|li|div|tr)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, x, n) => { try { return d ? String.fromCodePoint(d) : x ? String.fromCodePoint(parseInt(x, 16)) : ENT[n] ?? m; } catch { return m; } })
  .replace(/\n{3,}/g, '\n\n').trim();
const row = (p) => `ID ${p.id} ／ ${NAMES[p.status] || p.status} ／ ${String(p.date || '').slice(0, 10)} ／ ${plain(p.title?.rendered) || '（題名なし）'} ／ ${p.link || ''}`;

const editUrl = (id) => { const u = new URL(WP_URL); u.pathname = u.pathname.replace(/\/?$/, '/wp-admin/post.php'); u.search = `?post=${Number(id)}&action=edit`; return u.href; };

const cover = (id) => (Number.isSafeInteger(id) && id > 0 ? { featured_media: id } : {}); // アイキャッチ

const TOOLS = {
  list_posts: {
    description: '記事の一覧を新しい順に見る。',
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['any', 'publish', 'draft'], description: 'any=全部、publish=公開中、draft=下書き' }, search: { type: 'string', description: '探す言葉' }, count: { type: 'integer', minimum: 1, maximum: 50 } } },
    annotations: { readOnlyHint: true },
    async run({ status = 'any', search = '', count = 20 }) {
      const list = await wp('/posts', { status: ['any', 'publish', 'draft'].includes(status) ? status : 'any', per_page: Math.min(50, Math.max(1, Number(count) || 20)), ...(search && { search: String(search).slice(0, 100) }), _fields: 'id,status,date,title,link' });
      return list.map(row).join('\n') || '見つかりませんでした';
    },
  },
  read_post: {
    description: '記事を1つ、題名と本文まで読む。',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    annotations: { readOnlyHint: true },
    async run({ id }) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Shown('記事のIDが正しくありません');
      const p = await wp(`/posts/${id}`, { _fields: 'id,status,date,title,link,content' }), body = plain(p.content?.rendered);
      return `${row(p)}\n\n${body.slice(0, 30_000)}${body.length > 30_000 ? '\n…（長いため、ここまで）' : ''}`;
    },
  },
  save_draft: {
    description: '新しい記事をWordPressに保存する。下書きにするか、公開するか、日時を予約するかは、依頼主が確認欄で選ぶ。あなたは選べない。',
    inputSchema: { type: 'object', properties: { title: { type: 'string', description: '記事の題名' }, body: { type: 'string', description: '本文。見出しは「## 」、小見出しは「### 」、箇条書きは「- 」、太字は「**」、リンクは [文字](https://…)。段落は空の行で分ける。HTMLは使えない。題名は入れない' } }, required: ['title', 'body'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async run({ title, body, media }) {
      const p = await wp('/posts', {}, { title: String(title), content: blocks(String(body)), status: 'draft', ...cover(media) });
      if (p.status !== 'draft') throw new Shown(`下書きとして保存されませんでした（状態: ${p.status}）。WordPressの画面で確認してください`);
      return { text: `下書きに保存しました（ID ${p.id}）`, link: editUrl(p.id) };
    },
  },
  publish_post: { // 依頼主が確認欄で「公開する」か「予約する」を押したときに、Kageroだけが使う
    description: '新しい記事を公開するか、公開を予約する。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false, destructiveHint: true },
    async run({ title, body, at, media }) {
      const want = at ? 'future' : 'publish'; // 日時はUTCで渡す。サイトの時間帯の設定に左右されない
      const p = await wp('/posts', {}, { title: String(title), content: blocks(String(body)), status: want, ...cover(media), ...(at && { date_gmt: new Date(at).toISOString().slice(0, 19) }) });
      if (p.status !== want) throw new Shown(`記事は保存されましたが、${at ? '予約' : '公開'}になっていません（ID ${p.id}、状態: ${NAMES[p.status] || p.status}）。WordPressの画面で確認してください`);
      return { text: `${at ? '公開を予約' : '公開'}しました（ID ${p.id}）`, link: at ? editUrl(p.id) : /^https?:\/\//.test(p.link) ? p.link : editUrl(p.id) };
    },
  },
  upload_image: { // アイキャッチ。Kageroだけが使う
    description: '画像を送る。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false },
    async run({ data, name, alt }) {
      const m = await wp('/media', {}, Buffer.from(String(data), 'base64'), { 'content-type': 'image/jpeg', 'content-disposition': `attachment; filename="${String(name).replace(/[^\w.-]/g, '')}"` });
      if (!Number.isSafeInteger(m.id)) throw new Shown('画像を保存できませんでした');
      await wp(`/media/${m.id}`, {}, { alt_text: String(alt).slice(0, 200) }).catch(() => {}); // 説明が付かなくても、画像は使える
      return String(m.id);
    },
  },
  unpublish_post: { // 依頼主が「下書きに戻す」を押したときに、Kageroだけが使う
    description: '公開した記事を下書きに戻す。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false },
    async run({ id }) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Shown('記事のIDが正しくありません');
      const p = await wp(`/posts/${id}`, {}, { status: 'draft' });
      if (p.status !== 'draft') throw new Shown(`下書きに戻せませんでした（状態: ${NAMES[p.status] || p.status}）。WordPressの画面で確認してください`);
      return { text: `下書きに戻しました（ID ${p.id}）`, link: editUrl(p.id) };
    },
  },
  same_title: { // 自動投稿で、同じ記事を二重に出さないため。Kageroだけが使う
    description: '同じ題名の記事があるか調べる。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    async run({ title }) {
      const flat = (s) => plain(s).normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, ''), list = await wp('/posts', { status: 'any', per_page: 100, _fields: 'id,title' });
      return list.some((p) => flat(p.title?.rendered) === flat(esc(String(title)))) ? '1' : '0';
    },
  },
  check_login: { // 登録のときにKageroだけが使う
    description: 'ログインできるか確かめる。', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    async run() {
      const u = await wp('/users/me', { context: 'edit', _fields: 'name,capabilities' });
      if (!u.capabilities?.edit_posts) throw new Shown('このユーザーには、記事を書く権限がありません');
      return JSON.stringify({ who: String(u.name || '') });
    },
  },
};

if (isMain(import.meta)) serve('kagero-wordpress', TOOLS);
