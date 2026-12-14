import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.ts';

function readZipNames(zip: Buffer) {
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= zip.length) {
    const signature = zip.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    names.push(name);
    offset += 30 + nameLength + extraLength + compressedSize;
  }
  return names;
}

function readZipEntry(zip: Buffer, wanted: string) {
  let offset = 0;
  while (offset + 30 <= zip.length) {
    const signature = zip.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const start = offset + 30 + nameLength + extraLength;
    const compressed = zip.subarray(start, start + compressedSize);
    if (name === wanted) return method === 0 ? compressed : inflateRawSync(compressed);
    offset = start + compressedSize;
  }
  throw new Error(`zip 里没有 ${wanted}`);
}

test('extension package requires login and contains only extension files', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'markstack-ext-'));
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
    const denied = await fetch(`${base}/api/extension/package`);
    assert.equal(denied.status, 401);

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'bootstrap-test-pass', client: 'extension' }),
    });
    const session = await login.json() as { token: string };
    const changed = await fetch(`${base}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ currentPassword: 'bootstrap-test-pass', newPassword: 'changed-test-pass' }),
    });
    assert.equal(changed.status, 200);

    const response = await fetch(`${base}/api/extension/package`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /application\/zip/);
    assert.match(response.headers.get('content-disposition') || '', /markstack-extension\.zip/);
    const zip = Buffer.from(await response.arrayBuffer());
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    const names = readZipNames(zip);
    assert.ok(names.includes('manifest.json'));
    assert.ok(names.includes('presence.js'));
    assert.ok(names.every((name) => !name.includes('..') && !name.includes('initial-password') && !name.endsWith('.db')));
    const manifest = JSON.parse(readZipEntry(zip, 'manifest.json').toString('utf8'));
    assert.equal(manifest.name, 'MarkStack');
    assert.equal(manifest.content_scripts[0].js[0], 'presence.js');
    const presence = (await readFile(path.resolve('extension/presence.js'), 'utf8'));
    assert.equal(presence.includes('fetch('), false);
    assert.equal(presence.includes('localStorage'), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(dataDir, { recursive: true, force: true });
  }
});
