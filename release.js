// ZIPで入れた人に、最新版が公開されたことを知らせる。1日1回、サイトに置いた番号を見るだけで、こちらからは何も送らない
// ダウンロードも入れ替えも、本人がする。開くページは決まった1つで、サイトから受け取るのは番号だけ
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getSetting, ROOT, setSetting } from './db.js';

const FROM = 'https://kageroai.com/version.json', DAY = 24 * 60 * 60_000;
export const PAGE = 'https://kageroai.com/#start';
const me = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const nums = (v) => (/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v.split('.').map(Number) : null);
export function newer(a, b) {
  const x = nums(a), y = nums(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}
async function ask() {
  const r = await fetch(FROM, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(String(r.status));
  let s = '';
  for await (const c of r.body.pipeThrough(new TextDecoderStream())) { s += c; if (s.length > 2000) throw new Error('長すぎます'); }
  const { version } = JSON.parse(s);
  if (typeof version !== 'string' || !nums(version)) throw new Error('番号ではありません');
  return version;
}

// zip = 配布用のZIPで入れたものか（pack.js が、main を main.js にする）
export function start({ version = me.version, zip = me.main === 'main.js', changed = () => {}, first = 60_000, every = 30 * 60_000, now = Date.now } = {}) {
  let failed = 0, asking = null;
  const on = () => zip && !getSetting('release_off');
  const latest = () => { const v = getSetting('release_version'); return on() && newer(v, version) ? v : ''; };
  const check = () => (asking ??= (async () => {
    try {
      const before = latest(), v = await ask();
      setSetting('release_version', v); setSetting('release_at', String(now())); failed = 0;
      if (latest() !== before) changed();
    } catch (e) { failed = now(); throw e; } finally { asking = null; }
  })());
  // つながらないときは黙って、1時間より後にもう一度見る。時計が戻されていても止まらない
  const due = () => on() && Math.abs(now() - Number(getSetting('release_at'))) >= DAY && Math.abs(now() - failed) >= 60 * 60_000;
  const look = () => (due() ? check().catch(() => {}) : Promise.resolve());
  const t = [setTimeout(look, first), setInterval(look, every)]; t.forEach((x) => x.unref());
  return {
    state: () => ({ version, zip, on: on(), latest: latest(), at: Number(getSetting('release_at')) || 0 }),
    latest, look,
    set(v) { if (!zip) throw new Error('ZIPで入れたKageroでのみ使えます'); setSetting('release_off', v ? '' : '1'); changed(); },
    async now() {
      if (!on()) throw new Error('「最新版が公開されたら知らせる」をオンにしてください');
      try { await check(); } catch { throw new Error('最新版を確認できませんでした。インターネットの接続を確認し、時間をおいて試してください'); }
      return { version, latest: latest() };
    },
    stop: () => t.forEach((x) => clearTimeout(x)),
  };
}
