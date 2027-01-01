// GitHubのMCPサーバー（標準入出力で話す）。できるのは、許可されたリポジトリを読むこと、新しいIssueを作ること、
// 非公開のリポジトリに文字のファイルを保存することだけ。コードの変更・マージ・コメント・削除の道具は、はじめから持たせない。トークンは環境変数 GITHUB_PAT で受け取る
import { hidden, leaks } from './hidden.js';
import { isMain, serve, Shown } from './mcpserver.js';

const { GITHUB_PAT = '', KAGERO_GITHUB_API } = process.env;
const API = /^http:\/\/127\.0\.0\.1:\d+$/.test(KAGERO_GITHUB_API || '') ? KAGERO_GITHUB_API : 'https://api.github.com'; // 差し替えは、このPCの中の試験だけ

async function gh(path, query = {}, data, method = data ? 'POST' : 'GET') {
  if (!/^github_pat_\w+$/.test(GITHUB_PAT)) throw new Shown('「github_pat_」で始まるトークン（Fine-grained token）を入力してください。「ghp_」で始まるものは、権限が広すぎるため使えません');
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  let r;
  try {
    r = await fetch(url, { method, redirect: data ? 'error' : 'follow', signal: AbortSignal.timeout(data ? 60_000 : 20_000),
      headers: { authorization: 'Bearer ' + GITHUB_PAT, accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10', 'user-agent': 'Kagero', ...(data && { 'content-type': 'application/json' }) }, body: data && JSON.stringify(data) });
  } catch { throw new Shown(data ? 'GitHubから応答がありませんでした。作成されている可能性もあるため、GitHubの画面で確認してください' : 'GitHubに接続できません。インターネット接続を確認してください'); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) throw new Shown('GitHubに接続できませんでした。トークンが正しいか、有効期限が切れていないか確認してください');
  if (r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) throw new Shown('GitHubの利用回数の上限に達しました。しばらく待ってから、もう一度お試しください');
  if (r.status === 403 && method === 'PUT') throw new Shown('GitHubに拒否されました。ファイルの保存には、トークンの「Contents」の権限が「Read and write」である必要があります。GitHubのトークンの設定で変更してから、再試行してください');
  if (r.status === 403) throw new Shown('GitHubに拒否されました。トークンの権限（Contents・Pull requestsは読み取り、Issuesは読み書き）を確認してください');
  if (r.status === 404) throw Object.assign(new Shown('見つかりません。名前が正しいか、トークンの対象にそのリポジトリが入っているか確認してください'), { missing: true });
  // 確認した後に、同じファイルが変わったか、同じ名前で作られた。見ていない内容は上書きしない
  if (method === 'PUT' && (r.status === 409 || (r.status === 422 && /sha/i.test(j?.message)))) throw new Shown('確認している間に、GitHubのファイルが変更されました。上書きを避けるため、保存していません。もう一度Botに保存を頼んでください');
  if (r.status === 410) throw new Shown('このリポジトリでは、Issueが無効になっています');
  if (!r.ok || j == null) throw new Shown(`GitHubがエラーを返しました（${r.status}）${typeof j?.message === 'string' ? '\n' + j.message.slice(0, 200) : ''}`);
  return j;
}

export function repoPath(v) {
  const m = String(v ?? '').trim().replace(/^https:\/\/github\.com\//i, '').match(/^([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (!m || /^\.+$/.test(m[2])) throw new Shown('リポジトリは「所有者/名前」の形で指定してください');
  return `/repos/${m[1]}/${m[2]}`;
}
function filePath(v) {
  const parts = String(v ?? '').split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) throw new Shown('ファイルの場所が正しくありません');
  return parts;
}
const TEXT = /\.(md|markdown|txt|csv|tsv)$/i, LONG = 40_000;
const decode = (b) => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b); } catch { return null; } };
// 保存してよい場所か。名前が「.」で始まるもの（設定や自動実行）と、コードのファイルには書かない
export function savePath(v) {
  const parts = filePath(String(v ?? '').normalize('NFC').trim()), p = parts.join('/');
  if (!TEXT.test(p)) throw new Shown('保存できるのは、.md .txt .csv .tsv のファイルだけです');
  if (p.length > 200 || parts.some((x) => x.startsWith('.') || /[\\:*?"<>|\x00-\x1f\x7f]|[. ]$|^ /.test(x)) || hidden(parts.at(-1))) throw new Shown('このファイル名や場所には保存できません');
  return p;
}
async function privateRepo(id) {
  const r = await gh(repoPath(id));
  if (r.private !== true || (r.visibility ?? 'private') !== 'private') throw new Shown('保存できるのは、非公開（Private）のリポジトリだけです');
  if (r.archived) throw new Shown('このリポジトリは、読み取り専用（アーカイブ済み）です');
  return r;
}
const contents = (repo, p) => `${repoPath(repo)}/contents/${p.split('/').map(encodeURIComponent).join('/')}`;
const number = (n) => { if (!Number.isSafeInteger(n) || n < 1) throw new Shown('番号が正しくありません'); return n; };
const cut = (s, n) => (s.length > n ? s.slice(0, n) + '\n…（長いため、以降は省略しています）' : s);
const row = (i) => `#${i.number} ／ ${i.pull_request || i.head ? 'PR' : 'Issue'} ／ ${i.state === 'open' ? '未完了' : i.merged_at || i.pull_request?.merged_at ? 'マージ済み' : '完了'} ／ ${i.title} ／ ${i.user?.login || ''} ／ ${String(i.updated_at || '').slice(0, 10)}`;

// AIが書いた文から、通知・画像・HTMLの効き目を外す（コードの中はそのまま）
export function safeText(text) {
  let fence = false;
  return text.replace(/\r/g, '').split('\n').map((line) => {
    if (fence ? line === '```' : /^```[\w-]*$/.test(line)) { fence = !fence; return line; }
    return fence ? line : line.replace(/</g, '&lt;').replace(/!\[/g, '[').replace(/(^|[^\w])@(?=\w)/g, '$1@\u200b');
  }).join('\n') + (fence ? '\n```' : '');
}

const REPO = { type: 'string', description: 'リポジトリ。所有者/名前' };
const tool = (description, properties, required, run) => ({ description, inputSchema: { type: 'object', properties, required }, annotations: { readOnlyHint: true }, run });
const TOOLS = {
  list_repos: tool('使えるリポジトリを、更新の新しい順に見る。', {}, [], async () => {
    const list = await gh('/user/repos', { sort: 'pushed', per_page: 50 });
    return list.map((r) => `${r.full_name} ／ ${r.private ? '非公開' : '公開'} ／ 更新 ${String(r.pushed_at || '').slice(0, 10)} ／ ${r.description || ''}`).join('\n') || '見つかりませんでした。トークンの対象にリポジトリが入っていない可能性があります';
  }),
  list_issues: tool('IssueとPRの一覧を、更新の新しい順に見る。', { repo: REPO, state: { type: 'string', enum: ['open', 'closed', 'all'] } }, ['repo'], async ({ repo, state }) => {
    const list = await gh(repoPath(repo) + '/issues', { state: ['open', 'closed', 'all'].includes(state) ? state : 'open', sort: 'updated', per_page: 50 });
    return list.map(row).join('\n') || 'ありません';
  }),
  read_issue: tool('IssueかPRを1つ、コメントまで読む。PRは変更内容も出す。', { repo: REPO, number: { type: 'integer' } }, ['repo', 'number'], async ({ repo, number: n }) => {
    const p = repoPath(repo), i = await gh(`${p}/issues/${number(n)}`);
    const [comments, files] = await Promise.all([gh(`${p}/issues/${n}/comments`, { per_page: 50 }), i.pull_request ? gh(`${p}/pulls/${n}/files`, { per_page: 50 }) : []]);
    return cut([row(i), i.body || '（本文はありません）', ...comments.map((c) => `--- ${c.user?.login || ''} ${String(c.created_at).slice(0, 10)}\n${c.body}`),
      ...files.map((f) => `=== ${f.filename}（+${f.additions} -${f.deletions}）\n${hidden(f.filename) ? '（秘密情報を含む可能性があるため、表示しません）' : cut(f.patch || '（中身は表示できません）', 4000)}`)].join('\n\n'), 40_000);
  }),
  list_commits: tool('最近のコミットを見る。', { repo: REPO }, ['repo'], async ({ repo }) =>
    (await gh(repoPath(repo) + '/commits', { per_page: 30 })).map((c) => `${c.sha.slice(0, 7)} ／ ${String(c.commit.author?.date || '').slice(0, 10)} ／ ${c.commit.message.split('\n')[0]}`).join('\n') || 'ありません'),
  read_file: tool('ファイルの中身か、フォルダの一覧を見る。pathを空にすると一番上のフォルダ。', { repo: REPO, path: { type: 'string' } }, ['repo'], async ({ repo, path }) => {
    const parts = filePath(path);
    if (parts.length && hidden(parts.at(-1))) throw new Shown('秘密情報を含む可能性があるファイルのため、表示しません');
    const j = await gh(`${repoPath(repo)}/contents/${parts.map(encodeURIComponent).join('/')}`);
    if (Array.isArray(j)) return j.map((f) => `${f.type === 'dir' ? 'フォルダ' : 'ファイル'} ／ ${f.path}`).join('\n') || '（空です）';
    if (j.type !== 'file' || hidden(j.path || '') || hidden(j.name || '')) throw new Shown('このファイルは表示できません');
    const b = Buffer.from(j.content || '', 'base64');
    if (j.encoding !== 'base64' || b.includes(0)) throw new Shown('大きすぎるか、文字のファイルではないため、表示できません');
    return cut(b.toString('utf8'), LONG);
  }),
  create_issue: {
    description: '新しいIssueを作る。今あるIssueやコードは変えられない。',
    inputSchema: { type: 'object', properties: { repo: REPO, title: { type: 'string' }, body: { type: 'string', description: '本文（Markdown）。画像・HTML・人への通知（@名前）は使えない' } }, required: ['repo', 'title', 'body'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async run({ repo, title, body }) {
      const i = await gh(repoPath(repo) + '/issues', {}, { title: String(title), body: safeText(String(body)) });
      return { text: `Issueを作成しました（#${i.number}）`, link: String(i.html_url || '') };
    },
  },
  save_file: {
    description: '非公開のリポジトリに、文章や表のファイル（.md .txt .csv .tsv）を1つ保存する。同じ場所にファイルがあれば、内容を丸ごと置き換える更新になる。更新のときは、先に read_file で今の内容を読み、変えない部分も含めた全文を渡す。',
    inputSchema: { type: 'object', properties: { repo: REPO, path: { type: 'string', description: '保存する場所とファイル名。例: 記事/冬の散歩.md' }, content: { type: 'string', description: 'ファイルの全文' } }, required: ['repo', 'path', 'content'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    // sha = 確認欄を作ったときの、元のファイルの印。変わっていたらGitHubが断る
    async run({ repo, title, body, sha, crlf, bom }) {
      const p = savePath(title);
      if (leaks(String(body))) throw new Shown('パスワードや鍵らしい文字が含まれているため、保存できません');
      await privateRepo(repo); // OKを待つ間に公開へ変わっているかもしれない
      const text = (bom ? '\ufeff' : '') + (crlf ? String(body).replace(/\n/g, '\r\n') : String(body));
      const j = await gh(contents(repo, p), {}, { message: `Kagero: ${p} を${sha ? '更新' : '保存'}`, content: Buffer.from(text).toString('base64'), ...(sha && { sha }) }, 'PUT');
      return { text: `ファイルを${sha ? '更新' : '保存'}しました`, link: String(j.content?.html_url || '') };
    },
  },
  // 次の3つは、Kageroだけが使う
  resolve_file: tool('保存する場所と、今ある内容を確かめる。', {}, [], async ({ id, path }) => {
    const p = savePath(path), r = await privateRepo(id);
    let j; try { j = await gh(contents(id, p)); } catch (e) { if (!e.missing) throw e; }
    const out = { id: r.full_name, name: `${r.full_name}（非公開）`, path: p };
    if (!j) return JSON.stringify(out);
    if (Array.isArray(j) || j.type !== 'file' || j.path !== p) throw new Shown('同じ名前のフォルダなどがあるため、保存できません');
    const old = j.encoding === 'base64' ? decode(Buffer.from(j.content || '', 'base64')) : null;
    if (old == null || old.includes('\0')) throw new Shown('今あるファイルを文字として読み取れないため、更新できません。別の名前にしてください');
    if (old.length > LONG) throw new Shown('今あるファイルが長すぎるため、更新できません。別の名前にしてください');
    return JSON.stringify({ ...out, sha: j.sha, old: old.replace(/^\ufeff/, '').replace(/\r\n/g, '\n'), crlf: old.includes('\r\n'), bom: old.startsWith('\ufeff') });
  }),
  resolve_parent: tool('作る場所を確かめる。', {}, [], async ({ id }) => {
    const r = await gh(repoPath(id));
    if (r.has_issues === false) throw new Shown('このリポジトリでは、Issueが無効になっています');
    return JSON.stringify({ id: r.full_name, name: `${r.full_name}（${r.private ? '非公開' : '公開・だれでも読めます'}）` });
  }),
  check_login: tool('接続できるか確かめる。', {}, [], async () => {
    const [me, repos] = await Promise.all([gh('/user'), gh('/user/repos', { per_page: 1 })]);
    return JSON.stringify({ who: me.login, note: repos.length ? '' : '接続できましたが、使えるリポジトリがまだありません。トークンの「Repository access」で選んでください' });
  }),
};
if (isMain(import.meta)) serve('kagero-github', TOOLS);
