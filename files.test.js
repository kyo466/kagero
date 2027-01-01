// 付けたファイルの読み取り。Officeのファイルは、同じ作りのzipをその場で作って確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { MAX_FILES, room, take } from './files.js';

function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name), z = deflateRawSync(Buffer.from(body)), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8, 8); h.writeUInt32LE(z.length, 18); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(z.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, z); dir.push(c, n); at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const f = (name, body) => ({ name, data: Buffer.from(body).toString('base64') });
const read = (name, body, opt) => take([f(name, body)], opt)[0];
const all = { sees: ['image', 'pdf'] };

test('文章のファイルは、文字コードを見分けて読む', () => {
  assert.equal(read('a.txt', '\ufeffこんにちは\r\n次').text, 'こんにちは\n次');
  assert.equal(read('a.csv', Buffer.from('93fa967b2c31', 'hex')).text, '日本,1');
  assert.equal(read('a.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('日本', 'utf16le')])).text, '日本');
});
test('Wordは、段落と表を読み、消した文字は読まない', () => {
  const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const x = `<w:document><w:body>${p('見積 &amp; 予定')}<w:p/><w:p><w:del><w:r><w:delText>消した</w:delText></w:r></w:del><w:r><w:t>残した</w:t></w:r></w:p><w:tbl><w:tr><w:tc>${p('品名')}</w:tc><w:tc><w:p/></w:tc><w:tc>${p('金額')}</w:tc></w:tr><w:tr><w:tc>${p('机')}</w:tc><w:tc>${p('1')}</w:tc><w:tc>${p('9000')}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  assert.equal(read('a.docx', zip({ 'word/document.xml': x })).text, '見積 & 予定\n\n残した\n品名\t\t金額\n机\t1\t9000');
});
test('Excelは、シートの名前、列の位置、日付を保ち、ふりがなは読まない', () => {
  const x = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="売上" sheetId="1" r:id="rId1"/><sheet name="控え" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>日付</t></si><si><r><t>金</t></r><r><t>額</t></r><rPh sb="0" eb="1"><t>キンガク</t></rPh></si><si/></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="176" formatCode="yyyy&quot;年&quot;m&quot;月&quot;"/><numFmt numFmtId="177" formatCode="#,##0&quot;days&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="176"/><xf numFmtId="177"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="C1" t="s"><x:v>1</x:v></x:c></x:row><x:row r="2"/><x:row r="3"><x:c r="A3" s="1"><x:v>46384</x:v></x:c><x:c r="B3" s="2"/><x:c r="C3" s="3"><x:f>1+1</x:f><x:v>48000</x:v></x:c></x:row></x:sheetData></x:worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>中</t></is></c><c r="B1" s="2"><v>46384.5</v></c></row></sheetData></worksheet>',
  };
  assert.equal(read('a.xlsx', zip(x)).text, '■ シート「売上」\n日付\t\t金額\n\n2026-12-28\t\t48000\n\n\n■ シート「控え」（非表示）\n中\t2026-12-28 12:00');
});
test('PowerPointは、表示する順に読む', () => {
  const s = (t) => `<p:sld><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:sld>`;
  const x = { 'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>', 'ppt/slides/slide1.xml': s('後'), 'ppt/slides/slide2.xml': s('先') };
  assert.equal(read('a.pptx', zip(x)).text, '■ スライド1\n先\n\n■ スライド2\n後');
});
test('画像とPDFは、見られるAIにだけ。種類は名前ではなく中身で決める', () => {
  const jpg = Buffer.from('ffd8ffe000', 'hex');
  assert.equal(read('a.txt', jpg, all).kind, 'image');
  assert.equal(read('a.pdf', '%PDF-1.7 x', all).kind, 'pdf');
  assert.throws(() => read('a.jpg', jpg, { name: 'Grok Build' }), /Grok Buildは画像に対応していません/);
  assert.throws(() => read('a.pdf', '%PDF-1.7', { sees: ['image'], name: 'Codex' }), /CodexはPDFに対応していません/);
  assert.throws(() => read('a.pdf', '%PDF-1.7 /Encrypt 5 0 R', all), /保護されている/);
});
test('読めないもの、危ないもの、多すぎるものを断る', () => {
  for (const [name, body, why] of [['a.zip', 'PK\0\0', /読み取れません/], ['a.bin', 'PK\0\0', /対応していません/], ['a.xls', 'x', /xlsx の形式/], ['a.docx', 'x', /読み取れません/], ['.env', 'A=1', /鍵/], ['a.txt', '', /空/], ['a.txt', ' \n', /文字を取り出せません/]]) assert.throws(() => read(name, body), why);
  assert.throws(() => take(Array(MAX_FILES + 1).fill(f('a.txt', 'a'))), /4つまで/);
  assert.throws(() => take('x'), /4つまで/); assert.deepEqual(take(null), []);
  assert.throws(() => read('a.docx', zip({ 'word/document.xml': 'あ'.repeat(20 * 1024 * 1024) })), /読み取れません/, '膨らむzip');
  assert.equal(read('../a"<b>.txt', 'a').name, '..ab.txt');
});
test('zipは、中の一覧と文章を渡す。鍵、画像、不要なものの中身は渡さない', () => {
  const doc = zip({ 'word/document.xml': '<w:p><w:r><w:t>契約</w:t></w:r></w:p>' });
  const t = read('a.zip', zip({ 'メモ.txt': '予算は48000円', '書類/a.docx': doc, '.env': 'KEY=himitsu', 'b.jpg': 'gazou', 'node_modules/x.js': 'iranai', '書類/': '' }));
  assert.match(t.text, /（4件）[\s\S]*- \.env（鍵[\s\S]*- b\.jpg（中身は未確認）[\s\S]*■ ファイル「メモ\.txt」\n予算は48000円\n[\s\S]*■ ファイル「書類\/a\.docx」\n契約/);
  assert.doesNotMatch(t.text, /himitsu|gazou|iranai/); assert.equal(t.cut, 0);
  assert.throws(() => read('a.zip', zip({ 'b.jpg': 'x' })), /読める文章がありません/);
  const lock = zip({ 'a.txt': 'x' }); lock.writeUInt16LE(1, lock.length - 22 - 51 + 8); assert.throws(() => read('a.zip', lock), /パスワードで保護/);
  const sj = zip({ 'xxxx.txt': '中' }), at = sj.indexOf('xxxx.txt', 60); Buffer.from('93fa967b', 'hex').copy(sj, at); assert.match(read('a.zip', sj).text, /- 日本\.txt/, 'Windowsの古い形式の名前');
});
test('zipの中が多くても、長くても、決めた量に収める', () => {
  const many = Object.fromEntries([...Array(3000)].map((_, i) => [`d/${i}.txt`, 'あ'.repeat(3000)]));
  for (const local of [false, true]) { const t = read('a.zip', zip({ ...many, '最初に.txt': '大事' }), { local }); assert.ok(t.text.length <= room(local) && t.text.length > room(local) * 0.8, String(t.text.length)); assert.equal(t.cut, 1); assert.match(t.text, /大事/); assert.match(t.text, /ほか\d+件/); }
  const t = read('a.zip', zip({ 'bomb.txt': Buffer.alloc(60 * 1024 * 1024, 'a'), 'a.txt': 'ok' })); assert.match(t.text, /bomb\.txt（中身は未確認）[\s\S]*ok/);
});
test('大きいものは、元のファイルを残さない。PDFは15MBまで', () => {
  const big = zip({ 'a.txt': 'ok', 'v.mp4': randomBytes(16 * 1024 * 1024) }), t = read('a.zip', big);
  assert.equal(t.data, null); assert.equal(t.size, big.length); assert.match(t.text, /ok/);
  assert.throws(() => read('a.pdf', Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(15 * 1024 * 1024)]), all), /15MBまで/);
});
test('長いものは途中までにし、短いものの余りを回す', () => {
  const [a, b] = take([f('a.txt', 'a'.repeat(90_000)), f('b.txt', 'b'.repeat(1000))]);
  assert.deepEqual([a.text.length, a.cut, b.text.length, b.cut], [room(false) - 1000, 1, 1000, 0]);
  assert.equal(read('a.txt', 'a'.repeat(90_000), { local: true }).text.length, room(true));
});
