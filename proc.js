// 外部コマンドの実行（シェルを通さない）
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const AI = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Build' };
const missing = (cmd, cwd) => {
  const name = AI[path.basename(cmd, '.exe')];
  return name && (!cwd || existsSync(cwd)) ? `${name}の公式ツールが、このPCに見つかりません。インストールしてログインするか、ほかのAIを選んでください` : `${cmd} を起動できません（コマンドまたはフォルダが見つかりません）`;
};

// APIキーを外し、契約プランのログインで動かす。親のClaude Codeの設定も引き継がない。
export function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDE_CONFIG_DIR') continue;
    if (/^(ANTHROPIC_|OPENAI_|CLAUDE|XAI_|CURSOR_API_KEY$)/i.test(k) || /^CODEX_(API_KEY|ACCESS_TOKEN)$/i.test(k)) delete env[k];
  }
  return env;
}

export function killTree(child) {
  if (child?.abort) return child.abort();
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

export function run(cmd, args, { cwd, input = '', timeoutMs = 60_000, onChild, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: { ...cleanEnv(), ...env }, windowsHide: true });
    onChild?.(child);
    const out = [], err = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(e.code === 'ENOENT' ? missing(cmd, cwd) : e.message), { code: e.code }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${cmd} が時間内に終わりませんでした`));
      resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
