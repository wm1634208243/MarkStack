import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { helperToken, linuxAmd64Digest, manifestRevision, revisionFromConfig } from '../src/upgrade.ts';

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
    const deniedPost = await fetch(`${base}/api/system/upgrade`, { method: 'POST' });
    assert.equal(deniedPost.status, 401);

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
    const extensionPost = await fetch(`${base}/api/system/upgrade`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${extensionSession.token}` },
    });
    assert.equal(extensionPost.status, 403);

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

    const tokenDir = await mkdtemp(path.join(tmpdir(), 'markstack-upgrade-token-'));
    const tokenFile = path.join(tokenDir, 'upgrade.token');
    await writeFile(tokenFile, 'file-only-upgrade-token\n');
    const previousFile = process.env.MARKSTACK_UPGRADE_TOKEN_FILE;
    delete process.env.MARKSTACK_UPGRADE_TOKEN;
    process.env.MARKSTACK_UPGRADE_TOKEN_FILE = tokenFile;
    try {
      assert.equal(helperToken(), 'file-only-upgrade-token');
      const fileStatus = await fetch(`${base}/api/system/upgrade`, { headers: { cookie } });
      const fileBody = await fileStatus.json() as { helper: boolean };
      assert.equal(fileStatus.status, 200);
      assert.equal(fileBody.helper, false);
      assert.equal(JSON.stringify(fileBody).includes('file-only-upgrade-token'), false);
      const fileStarted = await fetch(`${base}/api/system/upgrade`, { method: 'POST', headers: { cookie } });
      assert.equal(fileStarted.status, 409);
    } finally {
      if (previousFile === undefined) delete process.env.MARKSTACK_UPGRADE_TOKEN_FILE;
      else process.env.MARKSTACK_UPGRADE_TOKEN_FILE = previousFile;
      await rm(tokenDir, { recursive: true, force: true });
    }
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
  const installer = await readFile(path.resolve('scripts/install-docker.sh'), 'utf8');
  const compose = await readFile(path.resolve('docker-compose.yml'), 'utf8');
  const dockerfile = await readFile(path.resolve('Dockerfile'), 'utf8');
  const operational = source.split('def self_check')[0];
  assert.equal(operational.includes('volume rm'), false);
  assert.equal(operational.includes('docker volume rm'), false);
  assert.equal(operational.includes('docker.sock'), true);
  assert.equal(source.includes('拒绝把 Docker 套接字挂进应用容器'), true);
  assert.equal(operational.includes('rm -v'), false);
  assert.equal(source.includes('markstack.role'), true);
  assert.equal(installer.includes('docker volume rm'), false);
  assert.equal(installer.includes('volume rm'), false);
  assert.match(installer, /MARKSTACK_UPGRADE_HELPER:-1/);
  assert.match(installer, /PWD:-\.}\/markstack-data/);
  assert.match(installer, /HOME\}\/\.markstack-data/);
  assert.match(installer, /cp -a/);
  assert.equal(installer.includes('docker volume rm'), false);
  const appRun = installer.slice(installer.lastIndexOf('docker run -d'));
  assert.equal(appRun.includes('docker.sock'), false);
  assert.match(appRun, /DATA_HOST/);
  const [appService, helperService] = compose.split(/^  upgrade-helper:/m);
  assert.equal(appService.includes('docker.sock'), false);
  assert.match(appService, /\.\/markstack-data:\/data/);
  assert.equal(appService.includes('${HOME}/.markstack-data:/data'), false);
  assert.match(appService, /\$\{HOME\}\/\.markstack-data:\/previous-host:ro/);
  assert.match(appService, /markstack-data:\/old:ro/);
  assert.match(appService, /cp -a/);
  assert.match(compose, /^volumes:\n  markstack-data:/m);
  assert.equal(compose.includes('volume rm'), false);
  assert.equal(compose.includes('MARKSTACK_PASSWORD'), false);
  assert.match(helperService, /\/var\/run\/docker\.sock/);
  assert.equal(helperService.includes('.markstack-data'), false);
  assert.equal(helperService.includes('markstack-data:/data'), false);
  assert.match(helperService, /markstack\.role:\s*upgrade-helper/);
  assert.match(dockerfile, /python3/);
  assert.match(dockerfile, /DOCKER_CLI_VERSION=27\.5\.1/);
  assert.match(dockerfile, /docker-\$\{DOCKER_CLI_VERSION\}\.tgz/);
  const checked = spawnSync('python3', ['scripts/upgrade-helper.py', '--self-check'], { encoding: 'utf8' });
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  assert.match(checked.stdout, /existing-directory ok/);
  assert.match(checked.stdout, /self-check ok/);
});

test('host data directory copies an existing volume only when it is empty', () => {
  const result = spawnSync('bash', ['-c', `
    set -euo pipefail
    src=$(mktemp -d)
    dst=$(mktemp -d)
    printf 'username=admin\\npassword=secret\\n' > "$src/initial-password.txt"
    printf 'db' > "$src/library.sqlite"
    chmod 600 "$src/initial-password.txt"
    copy() {
      local old="$1" data="$2"
      chmod 700 "$data"
      if [ -z "$(ls -A "$data")" ] && [ -n "$(ls -A "$old" 2>/dev/null || true)" ]; then
        cp -a "$old"/. "$data"/
        chmod 700 "$data"
      fi
      if [ -f "$data/initial-password.txt" ]; then
        chmod 600 "$data/initial-password.txt"
      fi
    }
    copy "$src" "$dst"
    test "$(cat "$dst/initial-password.txt")" = "$(printf 'username=admin\\npassword=secret\\n')"
    test "$(stat -c %a "$dst/initial-password.txt")" = 600
    test "$(stat -c %a "$dst")" = 700
    test -f "$src/library.sqlite"
    printf extra > "$src/extra.txt"
    copy "$src" "$dst"
    test ! -f "$dst/extra.txt"
    test -f "$src/extra.txt"
    test -f "$src/initial-password.txt"
    previous=$(mktemp -d)
    volume=$(mktemp -d)
    fresh=$(mktemp -d)
    printf from-home > "$previous/initial-password.txt"
    printf from-volume > "$volume/initial-password.txt"
    chmod 700 "$fresh"
    if [ -z "$(ls -A "$fresh")" ] && [ -n "$(ls -A "$previous")" ]; then
      cp -a "$previous"/. "$fresh"/
    elif [ -z "$(ls -A "$fresh")" ] && [ -n "$(ls -A "$volume")" ]; then
      cp -a "$volume"/. "$fresh"/
    fi
    test "$(cat "$fresh/initial-password.txt")" = from-home
    test "$(cat "$volume/initial-password.txt")" = from-volume
    test -d "$previous"
    rm -rf "$src" "$dst" "$previous" "$volume" "$fresh"
  `], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
