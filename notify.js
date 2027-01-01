// SlackとDiscordへのお知らせ。送るのは題名と状態だけで、会話の本文やファイルの中身は送らない。受け取りもしない
import { getSetting, setSetting } from './db.js';
import { lock, unlock } from './secret.js';

class Refused extends Error {} // もう一度送っても直らないもの
const fail = (m) => { throw new Error(m); };
const KINDS = {
  slack: { name: 'Slack', url: /^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+$/,
    body: (t, link) => ({ text: (t + link).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }) },
  // 4 = リンクの中身を広げない。parse: [] = 題名に @everyone などがあっても、呼び出しにしない
  discord: { name: 'Discord', url: /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/,
    body: (t, link) => ({ content: t.replace(/[\\*_~`|[\]<>]/g, '\\$&') + link, allowed_mentions: { parse: [] }, flags: 4 }) },
};
export const TOPICS = ['review', 'trouble', 'propose', 'schedule', 'auto'];
export const timing = { waits: [5_000, 30_000], gap: 1_100, limit: 15_000 }; // 送り直すまでの時間 / 続けて送る間隔
const MAX_WAITING = 30;

const urls = new Map(), errors = new Map(), lines = new Map(); // kind -> 戻したURL / 前回の失敗 / 送信の列
const pick = (kind) => (Object.hasOwn(KINDS, kind) ? KINDS[kind] : fail('通知先を選んでください'));
const off = () => getSetting('notify_off').split(',').filter(Boolean);
export const state = () => ({
  services: Object.fromEntries(Object.keys(KINDS).map((k) => [k, { on: !!getSetting('notify_' + k), error: errors.get(k) || '' }])),
  topics: Object.fromEntries(TOPICS.map((t) => [t, !off().includes(t)])),
});
export function setTopic(topic, on) {
  if (!TOPICS.includes(topic)) fail('通知の種類を選んでください');
  setSetting('notify_off', [...off().filter((t) => t !== topic), ...(on ? [] : [topic])].join(','));
}

// 理由にURLを含めない（URLを知っている人は、誰でも投稿できてしまうため）
async function post(kind, url, text, link = '') {
  const { name, body } = KINDS[kind];
  let r;
  try { r = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timing.limit), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body(text, link)) }); }
  catch { fail(`${name}に接続できませんでした`); }
  await r.body?.cancel().catch(() => {});
  if (r.ok) return;
  if (r.status === 429) throw Object.assign(new Error(`${name}への送信が多すぎます`), { wait: Math.min(60, Number(r.headers.get('retry-after')) || 5) * 1000 });
  if (r.status >= 500) fail(`${name}でエラーが発生しています（${r.status}）`);
  throw new Refused([401, 403, 404, 410].includes(r.status) ? `${name}に送信できませんでした。Webhook URLが無効になっているか、チャンネルがなくなっています` : `${name}に送信できませんでした（${r.status}）`);
}
async function urlOf(kind) {
  const saved = getSetting('notify_' + kind);
  if (!saved) fail(`${KINDS[kind].name}に接続していません`);
  if (urls.get(kind)?.saved !== saved) {
    try { urls.set(kind, { saved, url: await unlock(saved) }); } catch { throw new Refused(`${KINDS[kind].name}のWebhook URLを読み込めませんでした。切断して、もう一度接続してください`); }
  }
  return urls.get(kind).url;
}

// 届くことを確かめてから保存する
export async function connect(kind, value) {
  const k = pick(kind), url = String(value ?? '').trim();
  if (!k.url.test(url)) fail(`${k.name}のWebhook URLを確認してください`);
  await post(kind, url, 'Kageroと接続しました。お知らせはここに届きます。');
  const saved = await lock(url).catch(() => fail('Webhook URLを保存できませんでした'));
  setSetting('notify_' + kind, saved); errors.delete(kind);
}
export function disconnect(kind) { pick(kind); setSetting('notify_' + kind, ''); urls.delete(kind); errors.delete(kind); }
export async function test(kind) {
  pick(kind);
  try { await post(kind, await urlOf(kind), 'Kageroからのテスト送信です。'); errors.delete(kind); }
  catch (e) { errors.set(kind, e.message); throw e; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());
async function deliver(kind, saved, text, link) {
  for (let n = 0; ; n++) {
    if (getSetting('notify_' + kind) !== saved) return; // 待っている間に切断された
    try { await post(kind, await urlOf(kind), text, link); errors.delete(kind); return; }
    catch (e) {
      if (getSetting('notify_' + kind) !== saved) return;
      if (e instanceof Refused || n >= timing.waits.length) { errors.set(kind, e.message); console.error('お知らせの送信に失敗:', e.message); return; }
      await sleep(e.wait || timing.waits[n]);
    }
  }
}
export const short = (s, n = 60) => { const t = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return t.length > n ? t.slice(0, n).join('') + '…' : t.join(''); };
// topics のどれか1つでもオンなら、1通だけ送る。送れなくても、元の作業は止めない
// link = 公開した記事のURL
const safe = (link) => { try { const u = new URL(link); return /^https?:$/.test(u.protocol) ? '\n' + u.href.replace(/[<>|`\s]/g, encodeURIComponent) : ''; } catch { return ''; } };
export function tell(topics, head, detail, link = '') {
  try {
    if (![topics].flat().some((t) => !off().includes(t))) return;
    const text = `【${head}】${short(detail)}`;
    for (const kind of Object.keys(KINDS)) {
      const saved = getSetting('notify_' + kind);
      if (!saved) continue;
      const line = lines.get(kind) || { count: 0, last: Promise.resolve() };
      if (line.count >= MAX_WAITING) continue;
      line.count++; lines.set(kind, line);
      line.last = line.last.then(() => deliver(kind, saved, text, safe(link))).then(() => sleep(timing.gap)).finally(() => { line.count--; });
    }
  } catch (e) { console.error('お知らせの送信に失敗:', e.message); }
}
