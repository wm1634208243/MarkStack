import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { linuxAmd64Digest, manifestRevision, revisionFromConfig } from '../src/upgrade.ts';

test('upgrade status is web-only and does not leak a helper token', async () => {
  const previous = process.env.MARKSTACK_UPGRADE_TOKEN;
  process.env.MARKSTACK_UPGRADE_TOKEN = 'super-secret-upgrade-token';
  const dataDir = await mkdtemp(path.join(tmpdir(), 'markstack-upgrade-'));
  const { server } = createApp({
    dataDir,
    rateLimit: false,
    staticDir: '/tmp/markstack-no-static',
    password: 'bootstrap-test-pass',
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('服务器没有监听端口');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const denied = await fetch(`${base}/api/system/upgrade`);
    assert.equal(denied.status, 401);

    const extensionLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'bootstrap-test-pass', client: 'extension' }),
    });
    const extensionSession = await extensionLogin.json() as { token: string };
    await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${extensionSession.token}` },
      body: JSON.stringify({ currentPassword: 'bootstrap-test-pass', newPassword: 'changed-test-pass' }),
    });
    const extensionStatus = await fetch(`${base}/api/system/upgrade`, {
      headers: { Authorization: `Bearer ${extensionSession.token}` },
    });
    assert.equal(extensionStatus.status, 403);

    const webLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'changed-test-pass' }),
    });
    const cookie = String(webLogin.headers.get('set-cookie') || '').split(';')[0];
    const status = await fetch(`${base}/api/system/upgrade`, { headers: { cookie } });
    const body = await status.json() as { helper: boolean; commands: string[]; version: string };
    assert.equal(status.status, 200);
    assert.equal(body.helper, false);
    assert.equal(body.commands.length, 2);
    assert.equal(JSON.stringify(body).includes('super-secret-upgrade-token'), false);
    const started = await fetch(`${base}/api/system/upgrade`, { method: 'POST', headers: { cookie } });
    assert.equal(started.status, 409);
  } finally {
    if (previous === undefined) delete process.env.MARKSTACK_UPGRADE_TOKEN;
    else process.env.MARKSTACK_UPGRADE_TOKEN = previous;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('published image revision is read from the image label', () => {
  const revision = 'a'.repeat(40);
  assert.equal(revisionFromConfig({ config: { Labels: { 'org.opencontainers.image.revision': revision } } }), revision);
  assert.equal(revisionFromConfig({ config: { Labels: { 'org.opencontainers.image.revision': 'dev' } } }), '');
  assert.equal(manifestRevision({ annotations: { 'org.opencontainers.image.revision': revision } }), revision);
  assert.equal(linuxAmd64Digest({
    manifests: [
      { digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64' } },
      { digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } },
    ],
  }), 'sha256:amd');
});

test('upgrade helper does not delete volumes or mount the docker socket', async () => {
  const source = await readFile(path.resolve('scripts/upgrade-helper.py'), 'utf8');
  assert.equal(source.includes('volume rm'), false);
  assert.equal(source.includes('docker.sock'), true);
  assert.equal(source.includes('拒绝把 Docker 套接字挂进应用容器'), true);
  assert.equal(source.includes('rm -v'), false);
});
