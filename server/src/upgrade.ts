import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';

export const IMAGE = 'ghcr.io/wm1634208243/markstack:latest';
const REPO = 'wm1634208243/markstack';
const SOCKET = process.env.MARKSTACK_UPGRADE_SOCKET || '/run/markstack/upgrade.sock';
const REVISION_LABEL = 'org.opencontainers.image.revision';

const COMMANDS = [
  'curl -fsSL https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/install-docker.sh | bash',
  'docker compose pull && docker compose up -d',
];

let cache: { at: number; revision: string | null; error: string } | null = null;

export function currentRevision() {
  const value = String(process.env.MARKSTACK_REVISION || '').trim();
  return /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : '';
}

export function currentVersion() {
  const version = String(process.env.MARKSTACK_VERSION || '').trim();
  if (version && version !== 'dev') return version;
  const revision = currentRevision();
  return revision ? `sha-${revision.slice(0, 7)}` : '';
}

export function revisionFromConfig(config: any) {
  const labels = config?.config?.Labels || config?.Labels || {};
  const value = String(labels[REVISION_LABEL] || '').trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(value) ? value : '';
}

export function manifestRevision(manifest: any) {
  const direct = String(manifest?.annotations?.[REVISION_LABEL] || '').trim().toLowerCase();
  if (/^[0-9a-f]{40}$/.test(direct)) return direct;
  return revisionFromConfig(manifest);
}

export function linuxAmd64Digest(index: any) {
  const manifests = Array.isArray(index?.manifests) ? index.manifests : [];
  const match = manifests.find((item: any) => item?.platform?.os === 'linux' && item?.platform?.architecture === 'amd64');
  return String(match?.digest || '');
}

async function ghcrJson(url: string, token: string, accept: string) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: accept },
    redirect: 'follow',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`镜像仓库返回 ${response.status}`);
  return response.json() as Promise<any>;
}

export async function fetchLatestRevision() {
  const tokenResponse = await fetch(
    `https://ghcr.io/token?service=ghcr.io&scope=repository:${REPO}:pull`,
    { signal: AbortSignal.timeout(8000) },
  );
  if (!tokenResponse.ok) throw new Error('无法获取镜像仓库令牌');
  const token = String((await tokenResponse.json() as any).token || '');
  if (!token) throw new Error('镜像仓库没有返回令牌');
  const accept = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ].join(', ');
  const index = await ghcrJson(`https://ghcr.io/v2/${REPO}/manifests/latest`, token, accept);
  const annotated = manifestRevision(index);
  if (annotated) return annotated;
  const digest = linuxAmd64Digest(index);
  if (!digest.startsWith('sha256:')) return '';
  const manifest = await ghcrJson(`https://ghcr.io/v2/${REPO}/manifests/${digest}`, token, accept);
  const fromManifest = manifestRevision(manifest);
  if (fromManifest) return fromManifest;
  const configDigest = String(manifest?.config?.digest || '');
  if (!configDigest.startsWith('sha256:')) return '';
  const config = await ghcrJson(`https://ghcr.io/v2/${REPO}/blobs/${configDigest}`, token, 'application/json');
  return revisionFromConfig(config);
}

async function latestRevision() {
  const now = Date.now();
  if (cache && now - cache.at < 5 * 60 * 1000) return cache;
  try {
    const revision = await fetchLatestRevision();
    cache = { at: now, revision: revision || null, error: revision ? '' : '已发布镜像没有版本号' };
  } catch (error: any) {
    cache = { at: now, revision: null, error: error?.message || '无法检查新版本' };
  }
  return cache;
}

function pingHelper() {
  return new Promise<boolean>((resolve) => {
    if (!existsSync(SOCKET)) {
      resolve(false);
      return;
    }
    const socket = connect(SOCKET);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 1000);
    socket.on('connect', () => socket.write('PING\n'));
    socket.on('data', (chunk) => {
      if (String(chunk).includes('ok')) {
        clearTimeout(timer);
        socket.end();
        resolve(true);
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function upgradeStatus() {
  const current = currentRevision();
  const latest = await latestRevision();
  const helper = await pingHelper();
  const updateAvailable = Boolean(current && latest.revision && current !== latest.revision);
  return {
    version: currentVersion(),
    revision: current,
    latestVersion: latest.revision ? `sha-${latest.revision.slice(0, 7)}` : '',
    latestRevision: latest.revision || '',
    updateAvailable,
    checkError: latest.error,
    helper,
    image: IMAGE,
    commands: COMMANDS,
  };
}

export function helperToken() {
  const fromEnv = String(process.env.MARKSTACK_UPGRADE_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const file = process.env.MARKSTACK_UPGRADE_TOKEN_FILE || '/run/markstack/upgrade.token';
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function requestUpgrade() {
  const token = helperToken();
  if (!token || !existsSync(SOCKET)) {
    return Promise.reject(Object.assign(new Error('升级助手没有启用'), { status: 409 }));
  }
  return new Promise<void>((resolve, reject) => {
    const socket = connect(SOCKET);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error('升级助手没有响应'), { status: 502 }));
    }, 5000);
    socket.on('connect', () => socket.write(`UPGRADE ${token}\n`));
    socket.on('data', (chunk) => {
      buffer += String(chunk);
      if (buffer.includes('accepted')) {
        clearTimeout(timer);
        socket.end();
        resolve();
      } else if (buffer.includes('denied')) {
        clearTimeout(timer);
        socket.end();
        reject(Object.assign(new Error('升级助手拒绝了请求'), { status: 502 }));
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('无法连接升级助手'), { status: 502 }));
    });
  });
}
