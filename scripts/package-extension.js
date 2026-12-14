import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(root, 'extension');
const manifest = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));

if (manifest.manifest_version !== 3) throw new Error('扩展必须是 Manifest V3');
if (manifest.name !== 'MarkStack') throw new Error('扩展名称必须是 MarkStack');
if (manifest.background?.service_worker !== 'background.js') throw new Error('缺少后台脚本');

const required = [
  'manifest.json',
  'background.js',
  'merge.js',
  'popup.html',
  'popup.js',
  'popup.css',
  'presence.js',
  ...Object.values(manifest.icons || {}),
];
for (const file of required) {
  if (!existsSync(path.join(extensionDir, file))) throw new Error(`扩展文件缺失：${file}`);
}

const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });
const zipPath = path.join(outDir, 'markstack-extension.zip');
const result = spawnSync('python3', ['-c', `
import os, sys, zipfile
source, target = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as archive:
    for folder, _, names in os.walk(source):
        for name in names:
            full = os.path.join(folder, name)
            archive.write(full, os.path.relpath(full, source))
print(target)
`, extensionDir, zipPath], { stdio: 'inherit' });

if (result.status !== 0) process.exit(result.status || 1);
