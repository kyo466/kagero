// 試験用の偽GitHub（読む・Issueを作る・ファイルを保存する）
import http from 'node:http';
import { createHash } from 'node:crypto';
const sha = (b) => createHash('sha1').update(b).digest('hex');
export function fakeGithub({ port = 0, token = 'github_pat_himitsu' } = {}) {
  const repo = { full_name: 'kyo/kagero-test', private: true, has_issues: true, pushed_at: '2026-12-20T00:00:00Z', description: '試し' };
  const open_ = { full_name: 'kyo/open', private: false, has_issues: true, pushed_at: '2026-12-01T00:00:00Z' };
  const issues = [{ number: 1, title: '保存ボタンが2回押せる', state: 'open', user: { login: 'kyo' }, updated_at: '2026-12-20', body: '続けて押すと2件になります。' },
    { number: 2, title: '二重保存を直す', state: 'open', pull_request: {}, user: { login: 'kyo' }, updated_at: '2026-12-21', body: '' }];
  const files = { 'app.js': 'function save() {\n  post();\n}\n', '.env': 'KEY=himitsu' }, seen = [], canWrite = { on: true };
  const s = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname), d = b ? JSON.parse(b) : null;
    seen.push({ method: req.method, p, body: d });
    const send = (v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== 'Bearer ' + token) return send({}, 401);
    if (p === '/user') return send({ login: 'kyo' });
    if (p === '/user/repos') return send([repo, open_]);
    if (p === '/repos/kyo/open') return send(open_);
    const r = '/repos/kyo/kagero-test';
    if (p === r) return send(repo);
    if (p === r + '/issues' && req.method === 'POST') { const i = { number: issues.length + 1, state: 'open', html_url: `https://github.com/kyo/kagero-test/issues/${issues.length + 1}`, ...d }; issues.push(i); return send(i, 201); }
    if (p === r + '/issues') return send(issues);
    if (/\/comments$/.test(p)) return send([]);
    if (p === r + '/pulls/2/files') return send([{ filename: 'app.js', additions: 1, deletions: 0, patch: '+  if (busy) return;' }, { filename: 'x/.env', additions: 1, deletions: 0, patch: '+KEY=himitsu' }]);
    if (p === r + '/commits') return send([{ sha: 'abcdef1234', commit: { message: '最初\n詳細', author: { date: '2026-12-01' } } }]);
    if (p === r + '/contents/') return send(Object.keys(files).map((n) => ({ type: 'file', path: n })));
    if (req.method === 'PUT' && p.startsWith('/repos/kyo/kagero-test/contents/')) {
      const n = p.slice((r + '/contents/').length), have = files[n];
      if (!canWrite.on) return send({ message: 'Resource not accessible by personal access token' }, 403);
      if (have && !d.sha) return send({ message: 'Invalid request.\n\n"sha" wasn\'t supplied.' }, 422);
      if (d.sha && (!have || sha(have) !== d.sha)) return send({ message: `${n} does not match ${d.sha}` }, 409);
      files[n] = Buffer.from(d.content, 'base64'); return send({ content: { html_url: `https://github.com/kyo/kagero-test/blob/main/${encodeURI(n)}` } }, have ? 200 : 201);
    }
    const f = p.startsWith(r + '/contents/') && p.slice((r + '/contents/').length);
    if (f && files[f]) return send({ type: 'file', name: f, path: f, sha: sha(files[f]), encoding: 'base64', content: Buffer.from(files[f]).toString('base64') });
    const i = issues.find((x) => p === `${r}/issues/${x.number}`);
    return i ? send(i) : send({}, 404);
  });
  return new Promise((ok) => s.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${s.address().port}`, issues, files, repo, canWrite, seen, close: () => { s.close(); s.closeAllConnections(); } })));
}
