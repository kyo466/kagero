// だれがKageroを開けるかを決める。PC本体と、PCの画面で許可した端末だけを通す
import { isIP } from 'node:net';
import { existsSync } from 'node:fs';
import * as db from './db.js';
import { run } from './proc.js';

const EXE = 'C:\\Program Files\\Tailscale\\tailscale.exe';
async function whois(ip) {
  const r = await run(existsSync(EXE) ? EXE : 'tailscale', ['whois', '--json', ip], { timeoutMs: 10_000 });
  const n = r.code === 0 && JSON.parse(r.out).Node;
  if (!n?.StableID) throw new Error('Tailscaleの端末を確かめられません');
  return { id: n.StableID, name: String(n.ComputedName || n.Name || ip).slice(0, 60), os: String(n.Hostinfo?.OS || '').slice(0, 30) };
}

const known = new Map(); // ip -> { at, device }。通信のたびに問い合わせないよう、10分だけ覚える
async function device(ip, ask) {
  const k = known.get(ip);
  if (k && Date.now() - k.at < 600_000) return k.device;
  const entry = { at: Date.now(), device: ask(ip) };
  known.set(ip, entry);
  entry.device.catch(() => known.delete(ip));
  return entry.device;
}

// 'local' = PC本体 / 'ok' = 許可した端末 / 'pending' = 許可待ち / 'no' = 拒否
export async function check(headers, ask = whois) {
  const host = (headers.host || '').toLowerCase(), name = host.replace(/:\d+$/, '');
  if (headers.origin) {
    try { if (new URL(headers.origin).host !== host) return 'no'; } catch { return 'no'; }
  }
  if (headers['tailscale-funnel-request']) return 'no'; // 一般公開(Funnel)は拒否
  // Tailscaleは送り主のHostをそのまま渡すので、中継の印があれば、localhostと名乗ってもPC本体とは扱わない
  const relayed = Object.keys(headers).some((h) => h === 'forwarded' || h.startsWith('x-forwarded-') || h.startsWith('tailscale-'));
  if (!relayed) return name === 'localhost' || name === '127.0.0.1' ? 'local' : 'no';
  // この2つはTailscaleが必ず上書きする（端末側では偽れない）
  const ip = headers['x-forwarded-for'] || '';
  if (!name.endsWith('.ts.net') || !headers['tailscale-user-login'] || !isIP(ip)) return 'no';
  let d;
  try { d = await device(ip, ask); } catch { return 'no'; }
  const row = db.getDevice(d.id);
  if (!row) db.addDevice(d);
  return row?.allowed ? 'ok' : 'pending';
}
