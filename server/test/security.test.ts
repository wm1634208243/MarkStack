import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { isBlockedAddress } from '../src/security.ts';
import { renderMarkdown } from '../../shared/markdown.ts';

async function start(password = 'bootstrap-test-pass') {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'markstack-sec-'));
  const { server } = createApp({ dataDir, password, staticDir: '/tmp/markstack-no-static' });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return {
    base: `http://127.0.0.1:${address.port}`,
    async stop() {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test('private and metadata addresses are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.8', '172.16.4.1', '169.254.169.254', '0.0.0.0', '::1']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  assert.equal(isBlockedAddress('1.1.1.1'), false);
});

test('markdown does not render script or javascript urls', () => {
  const html = renderMarkdown([
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '[点我](javascript:alert(1))',
    '![图](javascript:alert(1))',
    '![图](data:text/html,<script>alert(1)</script>)',
    '正常 **粗体** 和 ~~删除线~~',
    '| 列 |',
    '| --- |',
    '| 值 |',
    '- [x] 完成',
    '  - 嵌套',
  ].join('\n'));
  assert.equal(/<script/i.test(html), false);
  assert.equal(/<img/i.test(html), false);
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('data:text'), false);
  assert.equal(html.includes('<strong>粗体</strong>'), true);
  assert.equal(html.includes('<del>删除线</del>'), true);
  assert.equal(html.includes('<table>'), true);
  assert.equal(html.includes('type="checkbox"'), true);
  assert.equal(html.includes('<ul>'), true);
});

test('unauthenticated data routes return 401 and no library body', async () => {
  const app = await start();
  try {
    const paths = [
      '/api/folders', '/api/bookmarks', '/api/notes', '/api/tags', '/api/lists',
      '/api/search?q=secret', '/api/sync/snapshot', '/api/trash', '/api/export/backup',
      '/api/export/notes.md', '/api/themes', '/api/maintenance/duplicates',
      '/api/system/upgrade',
    ];
    for (const pathName of paths) {
      const response = await fetch(`${app.base}${pathName}`);
      const body = await response.json() as { message?: string };
      assert.equal(response.status, 401, pathName);
      assert.equal(JSON.stringify(body).includes('secret'), false);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
    const health = await fetch(`${app.base}/api/health`);
    assert.equal(health.status, 200);
    assert.match(health.headers.get('content-security-policy') || '', /default-src 'self'/);
    const extension = await fetch(`${app.base}/api/bookmarks`, { headers: { Origin: 'chrome-extension://abcdefghijklmnop' } });
    assert.equal(extension.status, 401);
    assert.equal(extension.headers.get('access-control-allow-origin'), 'chrome-extension://abcdefghijklmnop');
    const website = await fetch(`${app.base}/api/bookmarks`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(website.headers.get('access-control-allow-origin'), null);
  } finally {
    await app.stop();
  }
});

test('login is rate limited and web sessions use an HttpOnly cookie', async () => {
  const app = await start();
  try {
    const web = await fetch(`${app.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'bootstrap-test-pass' }),
    });
    const webBody = await web.json() as { token?: string; user: { mustChangePassword: boolean } };
    assert.equal(webBody.token, undefined);
    const cookie = web.headers.get('set-cookie') || '';
    assert.match(cookie, /markstack_session=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await fetch(`${app.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' },
        body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
      });
    }
    const locked = await fetch(`${app.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    assert.equal(locked.status, 429);
  } finally {
    await app.stop();
  }
});

test('backup requires auth and restore can replace or merge', async () => {
  const app = await start();
  try {
    const denied = await fetch(`${app.base}/api/export/backup`);
    assert.equal(denied.status, 401);
    const login = await fetch(`${app.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'bootstrap-test-pass', client: 'extension' }),
    });
    const token = (await login.json() as { token: string }).token;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    await fetch(`${app.base}/api/auth/password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ currentPassword: 'bootstrap-test-pass', newPassword: 'changed-test-pass' }),
    });
    const folders = await (await fetch(`${app.base}/api/folders`, { headers })).json() as Array<{ id: string; special: string }>;
    const toolbar = folders.find((folder) => folder.special === 'toolbar');
    await fetch(`${app.base}/api/bookmarks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ folderId: toolbar?.id, title: '备份样本', url: 'https://example.com/backup' }),
    });
    await fetch(`${app.base}/api/notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: '备份笔记', content: '不要丢' }),
    });
    const backup = await (await fetch(`${app.base}/api/export/backup`, { headers })).json() as {
      format: string;
      library: { bookmarks: Array<{ title: string; archive_text?: string }>; notes: Array<{ title: string }> };
    };
    assert.equal(backup.format, 'markstack-backup');
    assert.equal(backup.library.bookmarks.some((item) => item.title === '备份样本'), true);
    assert.equal(JSON.stringify(backup).includes('password_hash'), false);
    const replaced = await fetch(`${app.base}/api/import/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...backup, mode: 'replace', confirm: 'REPLACE' }),
    });
    assert.equal(replaced.status, 200);
    const unconfirmed = await fetch(`${app.base}/api/import/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...backup, mode: 'replace' }),
    });
    assert.equal(unconfirmed.status, 400);
    await fetch(`${app.base}/api/bookmarks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ folderId: toolbar?.id, title: '合并新增', url: 'https://example.com/merge' }),
    });
    const merged = await fetch(`${app.base}/api/import/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...backup, mode: 'merge' }),
    });
    assert.equal(merged.status, 200);
    const titles = (await (await fetch(`${app.base}/api/bookmarks`, { headers })).json() as Array<{ title: string }>)
      .map((item) => item.title);
    assert.equal(titles.includes('备份样本'), true);
    assert.equal(titles.includes('合并新增'), true);
  } finally {
    await app.stop();
  }
});
