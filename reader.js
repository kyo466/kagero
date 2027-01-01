// 依頼主が会話に貼ったURLのページを読み、文章だけを取り出す。開くのはKageroで、AIはネットに触れない
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const MAX_PAGES = 3, MAX_TEXT = 15_000, MAX_BYTES = 3_000_000, MAX_HOPS = 5, TIMEOUT = 15_000;
class Unread extends Error {} // 画面にそのまま出してよい理由
const fail = (m) => { throw new Unread(m); };

// ---- 開いてよい場所 ----
// PCの中、家の中の機器、Tailscaleの端末などは開かない
const closed = new BlockList();
for (const [net, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) closed.addSubnet(net, n, 'ipv4');
const open6 = new BlockList(); open6.addSubnet('2000::', 3, 'ipv6'); // IPv6は、公開されている範囲だけ
for (const [net, n] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) closed.addSubnet(net, n, 'ipv6');
export const isPublic = (ip) => (isIP(ip) === 4 ? !closed.check(ip, 'ipv4') : isIP(ip) === 6 && open6.check(ip, 'ipv6') && !closed.check(ip, 'ipv6'));
const INSIDE = 'PCや家の中のアドレスは開けません';
// 名前から調べた住所を、つなぐ直前に確かめる。確かめた住所にそのままつなぐので、後からすり替えられない
const lookup = (allow) => (host, opt, cb) => dns.lookup(host, { ...opt, all: true }, (e, list) => {
  if (e) return cb(e);
  if (!list.length || list.some((a) => !allow(a.address))) return cb(new Unread(INSIDE));
  if (opt.all) cb(null, list); else cb(null, list[0].address, list[0].family);
});

// ---- 会話の中のURL ----
// 日本語が続けて書かれることが多いので、URLは半角の文字だけで切る。貼り付けた結果などの ``` の中は見ない
export function findUrls(text) {
  const out = [];
  for (let u of text.replace(/```[\s\S]*?(```|$)/g, ' ').match(/https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+/gi) || []) {
    for (;;) {
      const before = u;
      u = u.replace(/[.,;:!?'*]+$/, '');
      for (const [a, b] of ['()', '[]']) if (u.endsWith(b) && u.split(b).length > u.split(a).length) u = u.slice(0, -1);
      if (u === before) break;
    }
    try { u = new URL(u).href; } catch { continue; }
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

// ---- 取りに行く ----
function get(url, { allow, signal }) {
  const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(u.protocol)) fail('開けない種類のURLです');
  if (u.username || u.password) fail('ユーザー名やパスワードが入ったURLは開けません');
  if (isIP(host) && !allow(host)) fail(INSIDE);
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, { signal, lookup: lookup(allow), agent: false,
      headers: { 'user-agent': 'Kagero/0.1 (+https://kageroai.com)', accept: 'text/html,text/plain;q=0.9,*/*;q=0.1', 'accept-language': 'ja,en;q=0.7', 'accept-encoding': 'gzip, deflate, br' } }, (res) => {
      const type = String(res.headers['content-type'] || '').toLowerCase(), done = (v) => { res.destroy(); resolve(v); };
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) return done({ next: new URL(res.headers.location, u).href });
      if (res.statusCode !== 200) return done({ status: res.statusCode });
      if (!/^(text\/(html|plain|markdown|xml)|application\/(xhtml\+xml|json|xml))/.test(type)) return done({ bad: type });
      const parts = []; let size = 0, cut = false;
      res.on('data', (c) => { if (cut) return; size += c.length; parts.push(c); if (size > MAX_BYTES) { cut = true; reject(new Unread('ページが大きすぎます')); res.destroy(); } });
      res.on('end', () => {
        const raw = Buffer.concat(parts), max = { maxOutputLength: MAX_BYTES };
        try { resolve({ type, body: { gzip: gunzipSync, 'x-gzip': gunzipSync, br: brotliDecompressSync, deflate: inflateSync }[res.headers['content-encoding']]?.(raw, max) ?? raw }); }
        catch (e) { reject(new Unread(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'ページが大きすぎます' : 'ページの形式を読み取れませんでした')); }
      });
      res.on('error', reject); res.on('aborted', () => reject(new Unread('途中で接続が切れました')));
    });
    req.on('error', reject);
  });
}

// ---- 文章だけを取り出す ----
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', bull: '•', yen: '¥', times: '×', rarr: '→', larr: '←' };
const decode = (s) => s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, k) => {
  if (k[0] !== '#') return NAMED[k.toLowerCase()] ?? all;
  const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '';
});
const RAW = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'textarea', 'select', 'title', 'canvas', 'object']);
const SIDE = new Set(['nav', 'footer', 'aside', 'form', 'button', 'dialog', 'header']); // 本文の外によくあるもの
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'base', 'col', 'embed', 'track', 'param']);
const BLOCK = /^(p|div|section|article|main|h[1-6]|li|ul|ol|tr|table|blockquote|pre|br|hr|dt|dd|figure|figcaption|header|footer)$/;
const HIDDEN = /\s(hidden(?=[\s=>/]|$)|aria-hidden\s*=\s*["']?true|style\s*=\s*("[^"]*(display\s*:\s*none|visibility\s*:\s*hidden)|'[^']*(display\s*:\s*none|visibility\s*:\s*hidden)))/i;

function walk(html, only, side) { // only: この要素の中だけを読む
  const low = html.toLowerCase(), out = []; let i = 0, title = '', inside = only ? 0 : 1, skip = '', depth = 0, pre = 0;
  const put = (s) => { if (inside && !skip) out.push(s); };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    const text = html.slice(i, lt < 0 ? html.length : lt);
    if (text) put(decode(pre ? text : text.replace(/\s+/g, ' ')));
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); i = e < 0 ? html.length : e + 3; continue; }
    const m = /^<(\/?)([a-z][a-z0-9-]*)/.exec(low.slice(lt, lt + 40));
    if (!m) { if (/[!?/]/.test(html[lt + 1])) { const e = html.indexOf('>', lt); i = e < 0 ? html.length : e + 1; } else { put('<'); i = lt + 1; } continue; }
    // 属性の値の中の > では切らない
    let e = lt + m[0].length, q = '';
    for (; e < html.length; e++) { const c = html[e]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    const end = !!m[1], tag = m[2]; i = e + 1;
    if (!end && RAW.has(tag)) {
      const close = low.indexOf('</' + tag, i), stop = close < 0 ? html.length : close;
      if (tag === 'title' && !title) title = decode(html.slice(i, stop)).replace(/\s+/g, ' ').trim();
      const gt = html.indexOf('>', stop); i = gt < 0 ? html.length : gt + 1; continue;
    }
    if (skip) { if (tag === skip) { depth += end ? -1 : 1; if (!depth) skip = ''; } continue; }
    if (!end && !VOID.has(tag) && ((side && SIDE.has(tag)) || HIDDEN.test(html.slice(lt + m[0].length, Math.min(e, lt + 2000))))) { skip = tag; depth = 1; continue; }
    if (tag === only) inside = Math.max(0, inside + (end ? -1 : 1));
    if (tag === 'pre') pre = Math.max(0, pre + (end ? -1 : 1));
    if (BLOCK.test(tag)) put('\n');
    if (!end && /^h[1-6]$/.test(tag)) put('\n' + '#'.repeat(Number(tag[1])) + ' ');
    if (!end && tag === 'li') put('- ');
    if (end && (tag === 'td' || tag === 'th')) put(' | ');
  }
  return { title, text: out.join('').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() };
}
export function extract(html) {
  const all = walk(html, '', true);
  for (const only of ['article', 'main']) { const r = walk(html, only, false); if (r.text.length >= Math.max(300, all.text.length * 0.3)) return { title: all.title, text: r.text }; }
  if (all.text.length >= 80) return all;
  const loose = walk(html, '', false);
  return loose.text.length > all.text.length ? { title: all.title, text: loose.text } : all;
}
function toText({ type, body }) {
  const head = body.subarray(0, 4096).toString('latin1');
  const name = type.match(/charset=["']?([\w-]+)/)?.[1] || head.match(/<meta[^>]{0,200}charset=["']?([\w-]+)/i)?.[1] || 'utf-8';
  let s; try { s = new TextDecoder(name).decode(body); } catch { s = new TextDecoder().decode(body); }
  return /html/.test(type) || /^\s*<(!doctype html|html)/i.test(s) ? extract(s) : { title: '', text: s.trim() };
}

const STATUS = { 401: 'ログインが必要なページです', 402: '有料のページです', 403: 'このサイトは、自動での読み取りを断っています', 404: 'ページが見つかりません', 410: 'ページが見つかりません', 429: 'このサイトへのアクセスが多すぎます。しばらくしてからお試しください' };
const NET = { ENOTFOUND: 'サイトが見つかりません', EAI_AGAIN: 'ネットにつながっていません', ECONNREFUSED: 'サイトに接続できませんでした', ECONNRESET: '途中で接続が切れました' };
export async function readPage(url, { signal, allow = isPublic } = {}) {
  const limit = AbortSignal.timeout(TIMEOUT), both = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    let at = url, r;
    for (let hop = 0; ; hop++) {
      if (hop > MAX_HOPS) fail('転送が多すぎて開けませんでした');
      r = await get(at, { allow, signal: both });
      if (!r.next) break;
      at = r.next;
    }
    if (r.status) fail(STATUS[r.status] || `サイトがエラーを返しました（${r.status}）`);
    if (r.bad !== undefined) fail(/pdf/.test(r.bad) ? 'PDFは読めません' : '文章のページではありません');
    const { title, text } = toText(r);
    if (text.length < 40) fail('文章を取り出せませんでした。ログインが必要か、開いてから表示されるページの可能性があります');
    return { url: at, title: (title || new URL(at).hostname).slice(0, 120), text: text.slice(0, MAX_TEXT), cut: text.length > MAX_TEXT };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { url, error: e instanceof Unread ? e.message : limit.aborted ? '時間内に開けませんでした' : NET[e.code] || (/CERT|SSL|TLS|SIGNATURE/.test(e.code || '') ? '安全な接続を確かめられませんでした' : 'ページを開けませんでした') };
  }
}
export async function readAll(text, opt) {
  const urls = findUrls(text), pages = await Promise.all(urls.slice(0, MAX_PAGES).map((u) => readPage(u, opt)));
  // 1回に渡す量を決めて、ページの数で分ける
  const each = Math.floor(MAX_TEXT / Math.max(1, pages.filter((p) => p.text).length));
  for (const p of pages) if (p.text?.length > each) { p.text = p.text.slice(0, each); p.cut = true; }
  for (const u of urls.slice(MAX_PAGES)) pages.push({ url: u, error: `一度に読めるのは${MAX_PAGES}ページまでです` });
  return pages;
}
// AIに渡す形。ページの中の文が、囲みの外に出たように見せかけられないようにする
export const asNote = (pages) => pages.map((p) => (p.error ? `【読めなかったページ】${p.url}\n理由: ${p.error}`
  : `<ページ url="${p.url}">\n題名: ${p.title.replace(/<(?=\/?ページ)/g, '＜')}\n${p.text.replace(/<(?=\/?ページ)/g, '＜')}${p.cut ? '\n…（長いため、ここまで）' : ''}\n</ページ>`)).join('\n\n');
