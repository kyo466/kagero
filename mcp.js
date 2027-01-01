// MCPサーバーを起動して話す（標準入出力）。使い終わったら close する
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cleanEnv, killTree } from './proc.js';

export async function connect(cmd, args, env = {}, timeoutMs = 75_000) {
  const child = spawn(cmd, args, { env: { ...cleanEnv(), ...env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const wait = new Map();
  let next = 1, dead = null;
  const die = (e) => { dead ??= e; for (const w of wait.values()) w.reject(dead); wait.clear(); };
  child.on('error', () => die(new Error('外部ツールを起動できませんでした')));
  child.on('close', () => die(new Error('外部ツールが途中で停止しました')));
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    const w = wait.get(m.id);
    if (!w || m.method) return;
    wait.delete(m.id);
    m.error ? w.reject(new Error('外部ツールがエラーを返しました')) : w.resolve(m.result);
  });
  const ask = (method, params = {}) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const id = next++, timer = setTimeout(() => { wait.delete(id); reject(new Error('外部ツールから応答がありませんでした')); }, timeoutMs);
    const end = (f) => (v) => { clearTimeout(timer); f(v); };
    wait.set(id, { resolve: end(resolve), reject: end(reject) });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  // まず自分で終わるのを待つ。同時に強制終了すると、番号(PID)が使い回されて、無関係なプログラムを止めることがある
  const close = () => {
    child.stdin.end();
    const timer = setTimeout(() => killTree(child), 3000);
    child.once('exit', () => clearTimeout(timer));
    if (child.exitCode !== null) clearTimeout(timer);
  };
  try {
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Kagero', version: '1' } });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  } catch (e) { close(); throw e; }
  return {
    close,
    tools: async () => (await ask('tools/list')).tools,
    call: async (name, args) => {
      const r = await ask('tools/call', { name, arguments: args });
      const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      if (r.isError) throw new Error(text || '外部ツールの操作に失敗しました');
      return { text, link: r.structuredContent?.link || '' };
    },
  };
}
