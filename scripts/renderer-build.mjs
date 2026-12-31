import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { run } from './wails.mjs';

// Go embeds the entire renderer directory. Always rebuild for the target and
// check the emitted files before embedding (including lazy-loaded chunks).
export async function buildRenderer(target) {
  const android = target === 'android';
  const windows = process.platform === 'win32';
  run(windows ? 'npm.cmd' : 'npm', ['run', android ? 'build:android' : 'build'], { shell: windows });
  const root = 'out/renderer';
  const excluded = android
    ? ['main.App.DetachTerminal', 'main.App.SyncDetached', 'terminal:drop', 'terminal:docked', 'terminal:updated']
    : ['nohopCamera', 'nohopDownloads', 'nohopAlerts', 'nohopKeepAlive', 'nohop:photo', 'nohop:download-', 'UploadCameraPhoto',
      'ListSSHKeys', 'GenerateSSHKey', 'ImportSSHKey', 'DeleteSSHKey'];
  const files = await readdir(root, { recursive: true });
  if (!files.includes('practice.html')) throw Error('缺少离线练习页面');
  let total = 0;
  for (const file of files) {
    const name = path.join(root, file);
    const info = await stat(name);
    if (!info.isFile()) continue;
    total += info.size;
    if (!file.endsWith('.js')) continue;
    const script = await readFile(name, 'utf8');
    const bridge = excluded.find(value => script.includes(value));
    if (bridge) throw Error(`${target} 前端不应包含 ${bridge}（${file}）`);
  }
  console.log(`${target} 前端资源共 ${total} 字节`);
}
