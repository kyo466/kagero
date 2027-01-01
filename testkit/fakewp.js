// 試験用の偽WordPress（記事の作成と読み取りだけ）
import http from 'node:http';
export function fakeWp({ port = 0, user = 'editor', pass = 'abcd efgh', delay = 0, publisher = true } = {}) {
  const posts = [{ id: 1, status: 'publish', date: '2026-12-01T00:00:00', title: { rendered: 'バイクの冬支度 &#8211; 入門' }, link: 'http://x/1', content: { rendered: '<!-- wp:paragraph --><p>バッテリーを外します。</p><script>bad()</script>' } }];
  const seen = [], media = [];
  const s = http.createServer(async (req, res) => {
    const parts = []; for await (const c of req) parts.push(c); const raw = Buffer.concat(parts), json = /json/.test(req.headers['content-type'] || ''), b = json ? raw.toString() : '';
    const u = new URL(req.url, 'http://x'), r = u.searchParams.get('rest_route') || '';
    seen.push({ method: req.method, r, body: json ? b && JSON.parse(b) : raw, name: req.headers['content-disposition'] });
    const send = (v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (u.pathname === '/moved/') { res.writeHead(301, { location: 'https://other.example/' }); return res.end(); }
    if (seen.lost) return r === '/wp/v2/posts' && req.method === 'GET' ? send({ code: 'rest_invalid_param', message: '無効なパラメータ: status', data: { status: 400, params: { status: 'x' }, details: { status: { code: 'rest_forbidden_status', data: { status: 401 } } } } }, 400) // サーバーがログイン情報を捨てたとき
      : send({ code: req.method === 'POST' ? 'rest_cannot_create' : 'rest_not_logged_in', message: 'x' }, 401);
    if (req.headers.authorization !== 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')) return send({ code: 'incorrect_password' }, 401);
    if (r === '/wp/v2/users/me') return send({ name: '編集者', capabilities: { edit_posts: true } });
    if (r === '/wp/v2/posts' && req.method === 'POST') {
      await new Promise((k) => setTimeout(k, delay));
      const d = JSON.parse(b);
      if (!publisher && ['publish', 'future'].includes(d.status)) return send({ code: 'rest_cannot_publish', message: 'x' }, 403);
      if (d.status === 'future' && new Date(d.date_gmt + 'Z') - Date.now() < 60_000) d.status = 'publish'; // 本物と同じ動き
      const p = { date_gmt: d.date_gmt, id: posts.length + 1, status: d.status, date: '2026-12-26T00:00:00', title: { rendered: d.title }, link: 'http://x/?p=2', content: { rendered: d.content }, featured_media: d.featured_media };
      posts.push(p); return send(p, 201);
    }
    if (r === '/wp/v2/media' && req.method === 'POST') return media.fail ? send({ code: 'rest_cannot_create', message: 'x' }, 403) : send({ id: 900 + media.push(raw) }, 201);
    if (/^\/wp\/v2\/media\/\d+$/.test(r)) return send({ id: 1 });
    if (r === '/wp/v2/posts') return send(posts.filter((p) => u.searchParams.get('status') === 'any' || p.status === u.searchParams.get('status')));
    const p = posts.find((x) => r === '/wp/v2/posts/' + x.id);
    if (p && req.method === 'POST') Object.assign(p, JSON.parse(b));
    return p ? send(p) : send({ message: '無効な投稿 ID です。' }, 404);
  });
  return new Promise((ok) => s.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${s.address().port}/`, posts, seen, media, close: () => { s.close(); s.closeAllConnections(); } })));
}
