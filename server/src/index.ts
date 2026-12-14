import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '0.0.0.0';
const dataDir = process.env.DATA_DIR || path.join(repoRoot, 'data');

const { server, initialPassword, username } = createApp({
  dataDir,
  staticDir: process.env.STATIC_DIR || path.join(repoRoot, 'web', 'dist'),
});

if (initialPassword) {
  const file = path.join(dataDir, 'initial-password.txt');
  writeFileSync(file, `username=${username}\npassword=${initialPassword}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log('MarkStack 已生成初次启动密码，只打印这一次。登录后请立即修改，修改后这份文件会被删除。');
  console.log(`用户名：${username}`);
  console.log(`初次密码：${initialPassword}`);
}

server.listen(port, host, () => {
  console.log(`MarkStack 正在运行： http://127.0.0.1:${port}`);
});
