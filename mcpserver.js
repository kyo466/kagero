// 自作のMCPサーバーに共通の部分（標準入出力で話す）
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export class Shown extends Error {} // そのまま画面に出してよい説明
export const isMain = (meta) => !!process.argv[1] && meta.url === pathToFileURL(process.argv[1]).href;

// tools: { 名前: { description, inputSchema, annotations, run } }。run は文字列か { text, link } を返す
export function serve(name, tools) {
  async function answer({ method, params }) {
    if (method === 'initialize') return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } };
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: Object.entries(tools).map(([n, { run, ...t }]) => ({ name: n, ...t })) };
    if (method === 'tools/call') {
      if (!Object.hasOwn(tools, params?.name)) throw Object.assign(new Error('Unknown tool'), { code: -32602 });
      try {
        const v = await tools[params.name].run(params.arguments || {}), t = typeof v === 'string' ? { text: v } : v;
        return { content: [{ type: 'text', text: t.text }], ...(t.link && { structuredContent: { link: t.link } }) };
      } catch (e) { return { isError: true, content: [{ type: 'text', text: e instanceof Shown ? e.message : '外部ツールの操作に失敗しました' }] }; }
    }
    throw Object.assign(new Error('Method not found'), { code: -32601 });
  }
  createInterface({ input: process.stdin }).on('line', async (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id === undefined) return;
    const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...o }) + '\n');
    try { send({ result: await answer(m) }); } catch (e) { send({ error: { code: e.code || -32603, message: e.message } }); }
  });
}
