// Windowsの「フォルダーの参照」を開いて、選んだ場所を受け取る（PCの画面からだけ）
import { run } from './proc.js';

const SCRIPT = `[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }
$owner.Show(); $owner.Activate()
$d = New-Object Windows.Forms.FolderBrowserDialog -Property @{ Description = 'Kageroで使うフォルダを選んでください' }
if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`;
let open = false;
export async function pickFolder() {
  if (process.platform !== 'win32') throw new Error('フォルダの場所を入力してください');
  if (open) throw new Error('フォルダの選択画面がすでに開いています。ほかのウィンドウの後ろに隠れていないか確認してください');
  open = true;
  try {
    const r = await run('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new Error('フォルダの選択画面を開けませんでした。場所を入力してください');
    return r.out.trim();
  } finally { open = false; }
}
