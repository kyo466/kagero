// 会話に付けたファイル。画像とPDFはそのまま、文章とOfficeのファイルは文字だけを取り出してAIに渡す
import { inflateRawSync } from 'node:zlib';
import { hidden } from './hidden.js';

export const MAX_FILES = 4, MAX_MB = 100, MAX_ALL = MAX_MB * 1024 * 1024;
const MAX_IMAGE = 3.5 * 1024 * 1024, MAX_PDF = 15 * 1024 * 1024, MAX_XML = 40 * 1024 * 1024;
const KEEP = 15 * 1024 * 1024; // これより大きい元のファイルは残さず、取り出した文字だけを残す
export const room = (local) => (local ? 12_000 : 60_000); // AIに渡す文字数（1回の発言の合計）
export const TOO_BIG = `ファイルが大きすぎます。合わせて${MAX_MB}MBまでにしてください`;
const fail = (m) => { throw new Error(m); };

// ---- zip（Officeのファイルの入れ物でもある）----
function entries(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 65_600; i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) fail('zipではありません');
  const list = new Map(); let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) fail('zipが壊れています');
    const name = buf.readUInt16LE(at + 28), start = at + 46, flag = buf.readUInt16LE(at + 8), raw = buf.subarray(start, start + name);
    list.set(flag & 0x800 ? raw.toString('utf8') : decode(raw) ?? raw.toString('latin1'), { locked: flag & 1, how: buf.readUInt16LE(at + 10), size: buf.readUInt32LE(at + 20), at: buf.readUInt32LE(at + 42) });
    at = start + name + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return list;
}
function inflate(buf, f, max) {
  const from = f.at + 30 + buf.readUInt16LE(f.at + 26) + buf.readUInt16LE(f.at + 28), raw = buf.subarray(from, from + f.size);
  if (f.how !== 0 && f.how !== 8) fail('対応していない圧縮です');
  return f.how ? inflateRawSync(raw, { maxOutputLength: Math.max(1, max) }) : raw;
}
function unzip(buf) {
  const list = entries(buf); let left = MAX_XML;
  // 名前の頭（w: や x:）は、作ったアプリによって違うので外す
  return (name) => {
    const f = list.get(name); if (!f) return '';
    const out = inflate(buf, f, left);
    left -= out.length;
    return out.toString('utf8').replace(/<(\/?)[\w.-]+:/g, '<$1');
  };
}
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s) => s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, h, d, n) => {
  if (n) return NAMED[n.toLowerCase()];
  const c = h ? parseInt(h, 16) : Number(d); return c <= 0x10ffff ? String.fromCodePoint(c) : '';
});
const attr = (tag, name) => plain(tag.match(new RegExp(`\\s(?:[\\w.-]+:)?${name}="([^"]*)"`))?.[1] ?? '');
const each = (s, name) => s.match(new RegExp(`<${name}(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</${name}>)`, 'g')) || [];
// 段落の文字を並べる。表は、セルをタブ、行を改行で区切る
function paragraphs(xml) {
  let out = '', cell = 0;
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>|<(\/?)(p|tc|tr|br|tab|cr)(?=[\s/>])[^>]*?(\/?)>/g)) {
    const [, t, close, tag, self] = m;
    if (t !== undefined) out += plain(t);
    else if (tag === 'tc' && !self) { if (close) { out = out.replace(/ +$/, '') + '\t'; cell--; } else cell++; }
    else if (tag === 'tr' && close) out = out.replace(/\t$/, '') + '\n';
    else if (tag === 'tab' && !close && self) out += '\t';
    else if ((tag === 'br' || tag === 'cr') && !close) out += cell ? ' ' : '\n';
    else if (tag === 'p' && (close || self)) out += cell ? ' ' : '\n';
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const links = (xml) => new Map(each(xml, 'Relationship').map((r) => [attr(r, 'Id'), attr(r, 'Target')]));
const under = (dir, target) => (target.startsWith('/') ? target.slice(1) : `${dir}/${target}`);

function word(get) {
  const xml = get('word/document.xml') || fail('本文がありません');
  return paragraphs(xml.replace(/<Fallback(?:\s[^>]*)?>[\s\S]*?<\/Fallback>/g, '').replace(/<tabs>[\s\S]*?<\/tabs>/g, ''));
}
function slides(get) {
  const rel = links(get('ppt/_rels/presentation.xml.rels')), ids = each(get('ppt/presentation.xml'), 'sldId');
  if (!ids.length) fail('スライドがありません');
  return ids.map((s, i) => `■ スライド${i + 1}\n${paragraphs(get(under('ppt', rel.get(s.match(/\s[\w.-]+:id="([^"]*)"/)?.[1]) || '')).replace(/<Fallback(?:\s[^>]*)?>[\s\S]*?<\/Fallback>/g, ''))}`).join('\n\n');
}
// 日付は数で入っているので、表示の形を見て戻す
const isDate = (id, code) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58) || /[ymdhs]/i.test(code.replace(/"[^"]*"|\[(?!h+\]|m+\]|s+\])[^\]]*\]|\\./gi, '').replace(/general/gi, ''));
function dateText(v, from1904) {
  if (v < 0 || v > 2_958_465) return String(v);
  const n = v + (from1904 ? 1462 : v < 60 ? 1 : 0), d = new Date(Math.round((n - 25_569) * 86_400) * 1000).toISOString(), time = d.slice(11, 19).replace(/:00$/, '');
  return v < 1 ? time : v % 1 ? `${d.slice(0, 10)} ${time}` : d.slice(0, 10);
}
const column = (ref) => { let n = 0; for (const c of ref.match(/^[A-Z]{1,3}/)?.[0] || '') n = n * 26 + c.charCodeAt(0) - 64; return n; };
function sheets(get, max) {
  const book = get('xl/workbook.xml') || fail('シートがありません'), rel = links(get('xl/_rels/workbook.xml.rels')), old = /\sdate1904="(1|true)"/.test(book);
  const words = (xml) => [...xml.replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => plain(m[1])).join(''); // rPh = ふりがな
  const shared = each(get('xl/sharedStrings.xml'), 'si').map(words), style = get('xl/styles.xml');
  const codes = new Map(each(style, 'numFmt').map((f) => [Number(attr(f, 'numFmtId')), attr(f, 'formatCode')]));
  const dates = each(each(style, 'cellXfs')[0] || '', 'xf').map((x) => { const id = Number(attr(x, 'numFmtId')); return isDate(id, codes.get(id) || ''); });
  let out = '';
  for (const s of each(each(book, 'sheets')[0] || '', 'sheet')) {
    if (out.length > max) break;
    out += `${out ? '\n\n' : ''}■ シート「${attr(s, 'name')}」${/hidden/i.test(attr(s, 'state')) ? '（非表示）' : ''}\n`;
    const xml = get(under('xl', rel.get(s.match(/\s[\w.-]+:id="([^"]*)"/)?.[1]) || ''));
    let blank = false;
    for (const row of xml.matchAll(/<row(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      let line = '', at = 1;
      for (const [, head, inside = ''] of (row[1] || '').matchAll(/<c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = attr(head, 't'), v = plain(inside.match(/<v(?:\s[^>]*)?>([^<]*)<\/v>/)?.[1] ?? '');
        const text = type === 's' ? shared[v] ?? '' : type === 'inlineStr' ? words(inside) : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : !type || type === 'n' ? (v !== '' && dates[Number(attr(head, 's'))] ? dateText(Number(v), old) : v) : v;
        if (!text) continue;
        const col = column(attr(head, 'r')) || at;
        line += '\t'.repeat(Math.min(200, Math.max(0, col - at))) + text.replace(/\s*\n\s*/g, ' '); at = Math.max(at, col);
      }
      if (line) out += (blank ? '\n' : '') + line + '\n';
      blank = !line;
      if (out.length > max) break;
    }
  }
  return out.trim();
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  if (buf.includes(0)) return null;
  for (const name of ['utf-8', 'shift_jis']) try { return new TextDecoder(name, { fatal: true }).decode(buf); } catch { /* 次の文字コード */ }
  return null;
}
const IMAGES = [['ffd8ff', 'image/jpeg'], ['89504e470d0a1a0a', 'image/png']];
const OFFICE = { docx: word, xlsx: sheets, pptx: slides };

// zipの中の、文章とOfficeのファイルを読む。画像、PDF、中のzipなどは名前だけを伝える
const SKIP = /(^|\/)(__MACOSX|node_modules|\.git)\/|(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i, BINARY = /\.(jpe?g|png|gif|webp|heic|bmp|ico|pdf|zip|7z|rar|gz|mp[34]|m4a|mov|wav|avi|exe|dll|woff2?|ttf|otf|psd|ai|docm|xlsm|doc|xls|ppt)$/i;
function archive(buf, max) {
  const all = [...entries(buf)].map(([name, f]) => ({ ...f, name: name.replace(/\\/g, '/').replace(/[\u0000-\u001f]/g, '') })).filter((f) => !f.name.endsWith('/') && !SKIP.test(f.name));
  const deep = (f) => f.name.split('/').length, got = []; let left = MAX_ALL, cut = false;
  // 浅い場所のものから読む。数が多すぎると1つずつが短くなるので、1000文字に1つまで
  for (const f of all.toSorted((a, b) => deep(a) - deep(b))) {
    if (f.locked) { f.why = 'パスワードで保護'; continue; }
    if (hidden(f.name)) { f.why = '鍵やパスワードの可能性があるため除外'; continue; }
    if (BINARY.test(f.name)) { f.why = '中身は未確認'; continue; }
    if (got.length >= max / 1000) { f.why = '数が多いため中身は未確認'; cut = true; continue; }
    f.why = '中身は未確認';
    try {
      const out = inflate(buf, f, Math.min(left, MAX_XML)), ext = f.name.match(/\.(\w+)$/)?.[1].toLowerCase(); left -= out.length;
      const text = (Object.hasOwn(OFFICE, ext) ? OFFICE[ext](unzip(out), max) : decode(out))?.replace(/\r\n?/g, '\n').trim();
      if (text) { got.push({ name: f.name, text: text.slice(0, max + 1) }); f.why = ''; }
    } catch { cut = true; }
  }
  if (!got.length) fail(all.length && all.every((f) => f.locked) ? 'はパスワードで保護されているため、読めません' : 'の中に、読める文章がありません。画像とPDFは、ZIPから取り出して添付してください');
  let names = '', n = 0;
  for (const f of all) { const line = `- ${f.name}${f.why && `（${f.why}）`}\n`; if (names.length + line.length > max / 5) break; names += line; n++; }
  if (n < all.length) { names += `- ほか${all.length - n}件\n`; cut = true; }
  let room = max - names.length - 100;
  got.toSorted((a, b) => a.text.length - b.text.length).forEach((g, i) => {
    const size = Math.max(0, Math.floor(room / (got.length - i)) - g.name.length - 30);
    if (g.text.length > size) { g.text = g.text.slice(0, size) + '\n…（長いため、ここまで）'; cut = true; }
    room -= g.text.length + g.name.length + 15;
  });
  return { text: `ZIPの中のファイル（${all.length}件）\n${names}${got.map((g) => `\n■ ファイル「${g.name}」\n${g.text}\n`).join('')}`, cut };
}

function read({ name, data }, max) {
  name = String(name ?? '').replace(/[\u0000-\u001f<>"\\/]/g, '').trim().slice(-120) || 'ファイル';
  const buf = Buffer.from(String(data ?? ''), 'base64'), ext = name.match(/\.(\w+)$/)?.[1].toLowerCase() || '', no = (m) => fail(`「${name}」${m}`);
  if (!buf.length) no('は空のファイルです');
  if (buf.length > MAX_ALL) no(`は大きすぎます。${MAX_MB}MBまでです`);
  if (hidden(name)) no('には、パスワードや鍵が含まれている可能性があるため、送れません');
  const base = { name, size: buf.length, data: buf.length > KEEP ? null : buf, mime: 'application/octet-stream', text: '' };
  const image = IMAGES.find(([h]) => buf.toString('hex', 0, h.length / 2) === h);
  if (image) return buf.length > MAX_IMAGE ? no('は大きすぎます') : { ...base, kind: 'image', mime: image[1] };
  if (buf.subarray(0, 1024).includes('%PDF-')) {
    if (buf.length > MAX_PDF) no('は大きすぎます。PDFは15MBまでです');
    if (buf.includes('/Encrypt')) no('はパスワードなどで保護されているため、読めません');
    return { ...base, kind: 'pdf', mime: 'application/pdf' };
  }
  let text, cut = false;
  if (ext === 'zip') {
    try { ({ text, cut } = archive(buf, max)); } catch (e) { no(/^[はの]/.test(e.message) ? e.message : 'を読み取れませんでした。壊れている可能性があります'); }
  } else if (Object.hasOwn(OFFICE, ext)) {
    try { text = OFFICE[ext](unzip(buf), room(false)); } catch { no('を読み取れませんでした。壊れているか、パスワードで保護されている可能性があります'); }
  } else if (['doc', 'xls', 'ppt'].includes(ext)) no(`は古い形式です。${ext}x の形式で保存し直してください`);
  else text = decode(buf);
  if (text == null) no('の形式には対応していません');
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) no('から文字を取り出せませんでした');
  return { ...base, kind: 'text', text, cut };
}
// sees = そのAIが見られるもの（image / pdf）。文字のファイルは、どのAIにも渡せる
export function take(list, { sees = [], local = false, name = 'このAI' } = {}) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_FILES) fail(`一度に送れるファイルは${MAX_FILES}つまでです`);
  const files = list.map((f) => read(f || {}, room(local)));
  if (files.reduce((n, f) => n + f.size, 0) > MAX_ALL) fail(TOO_BIG);
  if (files.reduce((n, f) => n + (f.kind === 'text' ? 0 : f.size), 0) > MAX_PDF) fail('画像とPDFは、合わせて15MBまでにしてください');
  for (const f of files) if (f.kind !== 'text' && !sees.includes(f.kind)) fail(`${name}は${f.kind === 'pdf' ? 'PDF' : '画像'}に対応していません。${f.kind === 'pdf' ? 'Claude' : 'ClaudeかCodex'}のBotに送ってください`);
  // 長いものは途中までにする。短いファイルの余りは、長いファイルに回す
  let left = room(local); const texts = files.filter((f) => f.kind === 'text').sort((a, b) => a.text.length - b.text.length);
  texts.forEach((f, i) => { const n = Math.floor(left / (texts.length - i)); f.cut = f.cut || f.text.length > n ? 1 : 0; f.text = f.text.slice(0, n); left -= f.text.length; });
  return files;
}
// AIに渡す形。中の文が、囲みの外に出たように見せかけられないようにする
export const asFile = (name, text, cut) => `<ファイル 名前="${name}">\n${text.replace(/<(?=\/?ファイル)/g, '＜')}${cut ? '\n…（長いため、ここまで）' : ''}\n</ファイル>`;
