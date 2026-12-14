import { planReconcile, pushIsEmpty } from './merge.js';

const STATE_KEY = 'syncState';
const CONFIG_KEY = 'config';

async function readConfig() {
  const data = await chrome.storage.local.get(CONFIG_KEY);
  return data[CONFIG_KEY] || null;
}

async function readState() {
  const data = await chrome.storage.local.get(STATE_KEY);
  return data[STATE_KEY] || { shadow: {}, serverToBrowser: {} };
}

function flatten(nodes, acc = []) {
  for (const node of nodes) {
    acc.push({
      id: node.id,
      parentId: node.parentId || '0',
      title: node.title || '',
      url: node.url || null,
      index: typeof node.index === 'number' ? node.index : 0,
    });
    if (node.children) flatten(node.children, acc);
  }
  return acc;
}

async function request(config, pathname, options = {}) {
  const response = await fetch(new URL(pathname, config.serverUrl).toString(), {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.token}`,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `同步失败（${response.status}）`);
  return data;
}

function rememberTimes(state, result) {
  const rows = [...(result.folders || []), ...(result.bookmarks || [])];
  for (const row of rows) {
    const browserId = state.serverToBrowser[row.id];
    if (!browserId || !state.shadow[browserId]) continue;
    state.shadow[browserId].remoteUpdatedAt = row.updatedAt || Date.now();
    if (typeof row.position === 'number') state.shadow[browserId].remotePosition = row.position;
  }
}

async function applyOps(ops, state) {
  for (const op of ops) {
    if (op.type === 'remove') {
      try {
        await chrome.bookmarks.removeTree(op.browserId);
      } catch {
        try { await chrome.bookmarks.remove(op.browserId); } catch { /* already gone */ }
      }
      continue;
    }
    if (op.type === 'createFolder' || op.type === 'createBookmark') {
      const created = await chrome.bookmarks.create({
        parentId: op.parentBrowserId,
        title: op.title,
        ...(op.type === 'createBookmark' ? { url: op.url } : {}),
        index: op.index,
      });
      state.serverToBrowser[op.serverId] = created.id;
      state.shadow[created.id] = {
        serverId: op.serverId,
        title: created.title || op.title,
        url: created.url || null,
        parentBrowserId: op.parentBrowserId,
        index: created.index ?? op.index ?? 0,
        remotePosition: op.remotePosition ?? op.index ?? 0,
        isFolder: op.type === 'createFolder',
        remoteUpdatedAt: op.remoteUpdatedAt || 0,
        special: null,
      };
      continue;
    }
    if (op.type === 'update') {
      const changes = { title: op.title };
      if (op.url) changes.url = op.url;
      await chrome.bookmarks.update(op.browserId, changes);
      if (state.shadow[op.browserId]) {
        state.shadow[op.browserId].title = op.title;
        if (op.url) state.shadow[op.browserId].url = op.url;
      }
      continue;
    }
    if (op.type === 'move') {
      const moved = await chrome.bookmarks.move(op.browserId, {
        parentId: op.parentBrowserId,
        index: op.index,
      });
      if (state.shadow[op.browserId]) {
        state.shadow[op.browserId].parentBrowserId = op.parentBrowserId;
        state.shadow[op.browserId].index = moved.index ?? op.index ?? 0;
      }
      continue;
    }
    if (op.type === 'reorder') {
      for (let index = 0; index < op.orderedBrowserIds.length; index += 1) {
        const children = await chrome.bookmarks.getChildren(op.parentBrowserId);
        if (children[index]?.id === op.orderedBrowserIds[index]) continue;
        await chrome.bookmarks.move(op.orderedBrowserIds[index], {
          parentId: op.parentBrowserId,
          index,
        });
      }
      op.orderedBrowserIds.forEach((browserId, index) => {
        if (state.shadow[browserId]) state.shadow[browserId].index = index;
      });
    }
  }
}

let running = false;
let queued = false;

async function reconcile() {
  if (running) {
    queued = true;
    return { ok: false, pending: true };
  }
  running = true;
  try {
    const config = await readConfig();
    if (!config?.token || !config.serverUrl) return { ok: false, message: '尚未登录' };
    let state = await readState();
    for (let pass = 0; pass < 12; pass += 1) {
      const snapshot = await request(config, '/api/sync/snapshot');
      const localNodes = flatten(await chrome.bookmarks.getTree());
      const plan = planReconcile({
        localNodes,
        remote: snapshot,
        state,
        createId: () => crypto.randomUUID(),
      });
      state = plan.nextState;
      if (plan.ops.length) await applyOps(plan.ops, state);
      if (!pushIsEmpty(plan.push)) {
        const result = await request(config, '/api/sync/push', { method: 'POST', body: plan.push });
        rememberTimes(state, result);
      }
      await chrome.storage.local.set({ [STATE_KEY]: state });
      if (!plan.ops.length && pushIsEmpty(plan.push)) break;
    }
    await chrome.storage.local.set({ lastSyncAt: Date.now(), lastSyncError: '' });
    return { ok: true };
  } catch (error) {
    const message = error?.message || String(error);
    await chrome.storage.local.set({ lastSyncError: message });
    return { ok: false, message };
  } finally {
    running = false;
    if (queued) {
      queued = false;
      setTimeout(() => { reconcile(); }, 400);
    }
  }
}

function schedule() {
  clearTimeout(schedule.timer);
  schedule.timer = setTimeout(() => { reconcile(); }, 500);
}

chrome.bookmarks.onCreated.addListener(schedule);
chrome.bookmarks.onRemoved.addListener(schedule);
chrome.bookmarks.onChanged.addListener(schedule);
chrome.bookmarks.onMoved.addListener(schedule);
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('markstack-sync', { periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'markstack-sync') reconcile();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === 'status') {
      const data = await chrome.storage.local.get([CONFIG_KEY, 'lastSyncAt', 'lastSyncError']);
      sendResponse({
        serverUrl: data[CONFIG_KEY]?.serverUrl || 'http://127.0.0.1:8787',
        username: data[CONFIG_KEY]?.username || '',
        connected: Boolean(data[CONFIG_KEY]?.token),
        lastSyncAt: data.lastSyncAt || null,
        lastSyncError: data.lastSyncError || '',
      });
      return;
    }
    if (message?.type === 'login') {
      const serverUrl = String(message.serverUrl || '').replace(/\/$/, '');
      const username = String(message.username || '').trim();
      const response = await fetch(`${serverUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: message.password || '', client: 'extension' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        sendResponse({ ok: false, message: data.message || '登录失败' });
        return;
      }
      await chrome.storage.local.set({
        [CONFIG_KEY]: { serverUrl, username, token: data.token },
        [STATE_KEY]: { shadow: {}, serverToBrowser: {} },
        lastSyncError: '',
      });
      const result = await reconcile();
      sendResponse(result.ok ? { ok: true, username } : { ok: false, message: result.message || '已登录，但同步失败' });
      return;
    }
    if (message?.type === 'logout') {
      const config = await readConfig();
      await chrome.storage.local.set({
        [CONFIG_KEY]: { serverUrl: config?.serverUrl || 'http://127.0.0.1:8787', username: config?.username || '', token: '' },
        [STATE_KEY]: { shadow: {}, serverToBrowser: {} },
        lastSyncError: '',
      });
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === 'sync') {
      sendResponse(await reconcile());
      return;
    }
    if (message?.type === 'folders') {
      const config = await readConfig();
      if (!config?.token) {
        sendResponse({ ok: false, message: '尚未登录' });
        return;
      }
      sendResponse({ ok: true, folders: await request(config, '/api/folders') });
      return;
    }
    if (message?.type === 'save') {
      const config = await readConfig();
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!config?.token) {
        sendResponse({ ok: false, message: '尚未登录' });
        return;
      }
      if (!tab?.url || !/^https?:/i.test(tab.url)) {
        sendResponse({ ok: false, message: '只能保存 http 或 https 页面' });
        return;
      }
      const browserSync = message.browserSync !== false;
      const bookmark = await request(config, '/api/bookmarks', {
        method: 'POST',
        body: {
          folderId: message.folderId,
          title: tab.title || tab.url,
          url: tab.url,
          tags: String(message.tags || '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
          note: message.note || '',
          browserSync,
        },
      });
      if (message.archive) {
        try {
          await request(config, `/api/bookmarks/${bookmark.id}/archive`, { method: 'POST' });
        } catch (error) {
          await reconcile();
          sendResponse({
            ok: true,
            message: browserSync
              ? `已保存到浏览器书签。页面存档没有抓取：${error.message || error}`
              : `已只保存到 MarkStack。页面存档没有抓取：${error.message || error}`,
          });
          return;
        }
      }
      const result = await reconcile();
      sendResponse({
        ...result,
        ok: result.ok !== false,
        message: browserSync
          ? '已保存，并同步到浏览器书签'
          : '已只保存到 MarkStack，未加入浏览器书签',
      });
    }
  })().catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
  return true;
});
