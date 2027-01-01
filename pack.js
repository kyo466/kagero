// 配布用のZIPを作る: npm run pack
// Node.jsもElectronも中に入れるので、受け取った人は、展開して Kagero.exe を開くだけで使える
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = import.meta.dirname, OUT = path.resolve(process.argv[2] || path.join(ROOT, '..', 'kagero-launch')), ZIP = path.join(OUT, 'Kagero.zip');
// 組み立ては毎回新しい一時フォルダで行い、OUTの中ではKagero.zipだけを置き換える（使用中のKageroやデータを消さないため）
const TMP = await mkdtemp(path.join(tmpdir(), 'kagero-pack-')), DIR = path.join(TMP, 'Kagero');
const SKIP = /^(site|testkit)\/|\.test\.js$|\.md$|^(\.|package-lock|pack\.js|start\.bat|kagero_blue_wolf)/;
const from = path.join(ROOT, 'node_modules', 'electron', 'dist');
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((f) => f && !SKIP.test(f));
await rm(ZIP, { force: true }); await mkdir(OUT, { recursive: true });
// 言葉のファイルは日本語と英語だけにして、小さくする
await cp(from, DIR, { recursive: true, filter: (f) => !/[\\/]locales[\\/](?!ja\.pak|en-US\.pak)/.test(f) && !f.endsWith('default_app.asar') });
await rename(path.join(DIR, 'electron.exe'), path.join(DIR, 'Kagero.exe'));
await rename(path.join(DIR, 'LICENSE'), path.join(DIR, 'LICENSE.electron.txt'));
const app = path.join(DIR, 'resources', 'app');
for (const f of files) { await mkdir(path.dirname(path.join(app, f)), { recursive: true }); await cp(path.join(ROOT, f), path.join(app, f)); }
const { name, version, productName, license, type } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
await writeFile(path.join(app, 'package.json'), JSON.stringify({ name, version, productName, license, type, main: 'main.js' }, null, 2));
await cp(path.join(ROOT, 'LICENSE'), path.join(DIR, 'LICENSE.txt'));
await writeFile(path.join(DIR, 'はじめにお読みください.txt'), `\ufeffKagero ${version}

【始め方】
1. このフォルダを、ずっと置いておける場所（ドキュメントなど）に移す
2. 「Kagero.exe」を開く
3. 使いたいAIの公式ツールを、各社の案内に沿ってPCに入れ、自分の契約でログインする
   Claude Code / Codex / Antigravity / Grok Build のうち、使うものだけで大丈夫です

「WindowsによってPCが保護されました」と出たときは、https://kageroai.com/ からダウンロードしたものか確かめてから、「詳細情報」→「実行」を選んでください。

使い方は、Botを作って「どうやって使うの？」と聞いてください。画面の操作まで案内します。

【お問い合わせ】
不具合やご要望、ご質問は、dev@homura.works までメールでお送りください。
一人で作っているため、すぐに対応できないことや、ご要望に応えられないことがあります。

【最新版に入れ替える】
最新版が公開されると、メニューに「更新」が出ます（「設定」の「バージョン」でオフにできます）。1日1回、kageroai.comで番号を確認するだけで、会話や設定は送信しません。
1. 右下の通知領域のアイコンを右クリックして、Kageroを「終了」する
2. 最新版のZIPを展開し、中身をこのフォルダに上書きする
会話や設定は「data」フォルダにあり、上書きしても残ります。

【やめるとき】
「設定」の「起動」をオフにしてから終了し、このフォルダとデスクトップのアイコンを削除してください。会話や設定も消えます。

【知っておいてほしいこと】
- Windows 11用です。一人で作っている試作版です。
- 渡した文章やファイルは、使うAIの会社に送信されます（ローカルLLMを除く）。各社の利用規約に従って使ってください。
- 製品名とサービス名は、各社の商標または登録商標です。Kageroは、各社が提供または公認するものではありません。
- MITライセンスです（LICENSE.txt）。「Kagero」の名前と狼のロゴを、別の製品の名前や目印として使うことは許可していません。
`.replace(/\n/g, '\r\n'));
execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -A System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:K_DIR, $env:K_ZIP, 0, $true, [Text.Encoding]::UTF8)'], { env: { ...process.env, K_DIR: DIR, K_ZIP: ZIP }, stdio: 'inherit' });
// サイトに置くと、ZIPで入れた人に最新版が知らされる（release.js）。必ず、ZIPを置いた後に置く
await writeFile(path.join(OUT, 'version.json'), JSON.stringify({ version }) + '\n');
await rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`${ZIP}  ${((await stat(ZIP)).size / 1024 / 1024).toFixed(0)}MB  ${files.length}ファイル`);
