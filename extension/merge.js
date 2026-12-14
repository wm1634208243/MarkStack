/**
 * Pure bookmark reconcile planner shared by the extension and the tests.
 * Chrome is the local tree. MarkStack is the remote tree.
 * The browser wins when both sides changed since the last shadow snapshot.
 */

export const ROOT_BROWSER_IDS = {
  toolbar: '1',
  other: '2',
  mobile: '3',
};

const PROTECTED = new Set(['0', '1', '2', '3']);

export function normalizeUrl(url) {
  const value = String(url || '').trim();
  try {
    const parsed = new URL(value);
    parsed.hash = '';
    let text = parsed.toString();
    if (text.endsWith('/') && parsed.pathname !== '/') text = text.slice(0, -1);
    return text;
  } catch {
    return value;
  }
}

function normName(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function folderDepth(folder, byId) {
  let depth = 0;
  let current = folder;
  const seen = new Set();
  while (current?.parentId) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    depth += 1;
    current = byId.get(current.parentId);
  }
  return depth;
}

function localDepth(node, byId) {
  let depth = 0;
  let current = node;
  const seen = new Set();
  while (current?.parentId && current.parentId !== '0') {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    depth += 1;
    current = byId.get(current.parentId);
  }
  return depth;
}

function shadowFromLocal(local, serverId, remoteUpdatedAt, remotePosition, isFolder) {
  return {
    serverId,
    title: local.title || '',
    url: local.url || null,
    parentBrowserId: local.parentId,
    index: local.index,
    remotePosition,
    isFolder,
    remoteUpdatedAt: remoteUpdatedAt || 0,
    special: null,
  };
}

function isDirty(local, shadow) {
  if (!local || !shadow) return false;
  return local.title !== shadow.title
    || (local.url || null) !== (shadow.url || null)
    || local.parentId !== shadow.parentBrowserId
    || local.index !== shadow.index;
}

function emptyPush() {
  return { folders: [], bookmarks: [], deleteFolderIds: [], deleteBookmarkIds: [] };
}

export function pushIsEmpty(push) {
  return !push.folders.length && !push.bookmarks.length
    && !push.deleteFolderIds.length && !push.deleteBookmarkIds.length;
}

export function planReconcile({ localNodes, remote, state = {}, createId }) {
  if (typeof createId !== 'function') throw new Error('createId is required');
  const locals = localNodes || [];
  const localById = new Map(locals.map((node) => [node.id, node]));
  const originalShadow = state.shadow || {};
  const shadow = {};
  for (const [key, value] of Object.entries(originalShadow)) shadow[key] = { ...value };
  const serverToBrowser = { ...(state.serverToBrowser || {}) };

  const folders = remote.folders || [];
  const bookmarks = remote.bookmarks || [];
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const ops = [];
  const push = emptyPush();
  const pushed = new Set();
  const removed = new Set();
  const firstLinked = new Set();
  let pending = 0;

  const rootServerByBrowser = new Map();
  for (const [special, browserId] of Object.entries(ROOT_BROWSER_IDS)) {
    const remoteRoot = folders.find((folder) => folder.special === special && !folder.deletedAt);
    const local = localById.get(browserId);
    if (!remoteRoot || !local) continue;
    serverToBrowser[remoteRoot.id] = browserId;
    rootServerByBrowser.set(browserId, remoteRoot.id);
    shadow[browserId] = {
      serverId: remoteRoot.id,
      title: local.title || '',
      url: null,
      parentBrowserId: local.parentId || '0',
      index: local.index || 0,
      remotePosition: 0,
      isFolder: true,
      remoteUpdatedAt: remoteRoot.updatedAt || 0,
      special,
    };
  }

  function parentBrowser(serverParentId) {
    if (!serverParentId) return null;
    return serverToBrowser[serverParentId] || null;
  }

  function parentServerFromLocal(local) {
    if (!local?.parentId) return null;
    if (rootServerByBrowser.has(local.parentId)) return rootServerByBrowser.get(local.parentId);
    return shadow[local.parentId]?.serverId || null;
  }

  function remember(id) {
    pushed.add(id);
  }

  for (const folder of folders) {
    if (!folder.deletedAt || folder.special) continue;
    const browserId = serverToBrowser[folder.id];
    if (!browserId || PROTECTED.has(browserId)) continue;
    const local = localById.get(browserId);
    const previous = originalShadow[browserId];
    if (local && previous && isDirty(local, previous)) {
      const parentId = parentServerFromLocal(local);
      if (parentId) {
        push.folders.push({
          id: folder.id,
          parentId,
          name: local.title || '',
          position: local.index || 0,
        });
        remember(folder.id);
        shadow[browserId] = shadowFromLocal(local, folder.id, previous.remoteUpdatedAt || 0, local.index || 0, true);
      }
      continue;
    }
    if (local) ops.push({ type: 'remove', browserId });
    delete shadow[browserId];
    delete serverToBrowser[folder.id];
    removed.add(browserId);
  }

  for (const bookmark of bookmarks) {
    if (!bookmark.deletedAt) continue;
    const browserId = serverToBrowser[bookmark.id];
    if (!browserId || PROTECTED.has(browserId)) continue;
    const local = localById.get(browserId);
    const previous = originalShadow[browserId];
    if (local?.url && previous && isDirty(local, previous)) {
      const folderId = parentServerFromLocal(local);
      if (folderId) {
        push.bookmarks.push({
          id: bookmark.id,
          folderId,
          title: local.title || '',
          url: local.url,
          position: local.index || 0,
        });
        remember(bookmark.id);
        shadow[browserId] = shadowFromLocal(local, bookmark.id, previous.remoteUpdatedAt || 0, local.index || 0, false);
      }
      continue;
    }
    if (local) ops.push({ type: 'remove', browserId });
    delete shadow[browserId];
    delete serverToBrowser[bookmark.id];
    removed.add(browserId);
  }

  const used = new Set(Object.values(serverToBrowser));

  function freeChildren(parentBrowserId, foldersOnly) {
    return locals
      .filter((node) => node.parentId === parentBrowserId)
      .filter((node) => (foldersOnly ? !node.url : !!node.url))
      .filter((node) => !used.has(node.id) && !removed.has(node.id))
      .sort((a, b) => a.index - b.index);
  }

  const liveFolders = folders
    .filter((folder) => !folder.deletedAt && !folder.special)
    .sort((a, b) => folderDepth(a, folderById) - folderDepth(b, folderById) || a.position - b.position);

  for (const folder of liveFolders) {
    const parentBrowserId = parentBrowser(folder.parentId);
    const mapped = serverToBrowser[folder.id];
    if (!parentBrowserId) {
      pending += 1;
      continue;
    }
    if (mapped && removed.has(mapped)) continue;
    if (mapped && localById.has(mapped)) {
      const local = localById.get(mapped);
      const previous = originalShadow[mapped];
      used.add(mapped);
      if (previous && isDirty(local, previous)) {
        const parentId = parentServerFromLocal(local) || folder.parentId;
        push.folders.push({
          id: folder.id,
          parentId,
          name: local.title || '',
          position: local.index || 0,
        });
        remember(folder.id);
        shadow[mapped] = shadowFromLocal(local, folder.id, previous.remoteUpdatedAt || 0, previous.remotePosition, true);
      } else if (previous && (folder.updatedAt || 0) > (previous.remoteUpdatedAt || 0)) {
        if (local.title !== folder.name) {
          ops.push({ type: 'update', browserId: mapped, title: folder.name });
        }
        if (local.parentId !== parentBrowserId) {
          ops.push({
            type: 'move',
            browserId: mapped,
            parentBrowserId,
            index: folder.position || 0,
          });
        }
        shadow[mapped] = {
          ...shadowFromLocal(local, folder.id, folder.updatedAt || 0, folder.position || 0, true),
          title: folder.name,
          parentBrowserId,
          index: local.parentId === parentBrowserId ? local.index : (folder.position || 0),
        };
      } else {
        shadow[mapped] = {
          ...(previous || shadowFromLocal(local, folder.id, folder.updatedAt || 0, folder.position || 0, true)),
          serverId: folder.id,
          title: local.title || '',
          url: null,
          parentBrowserId: local.parentId,
          index: local.index,
          isFolder: true,
          special: null,
          remoteUpdatedAt: Math.max(folder.updatedAt || 0, previous?.remoteUpdatedAt || 0),
          remotePosition: previous?.remotePosition ?? folder.position ?? 0,
        };
      }
      continue;
    }

    const match = freeChildren(parentBrowserId, true)
      .find((node) => normName(node.title) === normName(folder.name));
    if (match) {
      used.add(match.id);
      serverToBrowser[folder.id] = match.id;
      firstLinked.add(folder.id);
      const titleDiffers = match.title !== folder.name;
      shadow[match.id] = shadowFromLocal(
        match,
        folder.id,
        titleDiffers ? 0 : (folder.updatedAt || 0),
        folder.position || 0,
        true,
      );
      if (titleDiffers) {
        push.folders.push({
          id: folder.id,
          parentId: folder.parentId,
          name: match.title || '',
          position: match.index || 0,
        });
        remember(folder.id);
      }
      continue;
    }

    ops.push({
      type: 'createFolder',
      parentBrowserId,
      title: folder.name,
      index: folder.position || 0,
      serverId: folder.id,
      remoteUpdatedAt: folder.updatedAt || 0,
      remotePosition: folder.position || 0,
    });
  }

  for (const bookmark of bookmarks) {
    if (bookmark.deletedAt) continue;
    if (bookmark.browserSync === false) {
      const browserId = serverToBrowser[bookmark.id];
      if (browserId && shadow[browserId]?.serverId === bookmark.id && localById.has(browserId)) {
        ops.push({ type: 'remove', browserId });
        removed.add(browserId);
        delete shadow[browserId];
        delete serverToBrowser[bookmark.id];
      }
      continue;
    }
    const parentBrowserId = parentBrowser(bookmark.folderId);
    if (!parentBrowserId) {
      pending += 1;
      continue;
    }
    const mapped = serverToBrowser[bookmark.id];
    if (mapped && removed.has(mapped)) continue;
    if (mapped && localById.has(mapped)) {
      const local = localById.get(mapped);
      const previous = originalShadow[mapped];
      used.add(mapped);
      if (previous && isDirty(local, previous)) {
        const folderId = parentServerFromLocal(local) || bookmark.folderId;
        if (local.url) {
          push.bookmarks.push({
            id: bookmark.id,
            folderId,
            title: local.title || '',
            url: local.url,
            position: local.index || 0,
          });
          remember(bookmark.id);
          shadow[mapped] = shadowFromLocal(local, bookmark.id, previous.remoteUpdatedAt || 0, previous.remotePosition, false);
        }
      } else if (previous && (bookmark.updatedAt || 0) > (previous.remoteUpdatedAt || 0)) {
        if (local.title !== bookmark.title || local.url !== bookmark.url) {
          ops.push({
            type: 'update',
            browserId: mapped,
            title: bookmark.title,
            url: bookmark.url,
          });
        }
        if (local.parentId !== parentBrowserId) {
          ops.push({
            type: 'move',
            browserId: mapped,
            parentBrowserId,
            index: bookmark.position || 0,
          });
        }
        shadow[mapped] = {
          ...shadowFromLocal(local, bookmark.id, bookmark.updatedAt || 0, bookmark.position || 0, false),
          title: bookmark.title,
          url: bookmark.url,
          parentBrowserId,
          index: local.parentId === parentBrowserId ? local.index : (bookmark.position || 0),
        };
      } else {
        shadow[mapped] = {
          ...(previous || shadowFromLocal(local, bookmark.id, bookmark.updatedAt || 0, bookmark.position || 0, false)),
          serverId: bookmark.id,
          title: local.title || '',
          url: local.url || null,
          parentBrowserId: local.parentId,
          index: local.index,
          isFolder: false,
          special: null,
          remoteUpdatedAt: Math.max(bookmark.updatedAt || 0, previous?.remoteUpdatedAt || 0),
          remotePosition: previous?.remotePosition ?? bookmark.position ?? 0,
        };
      }
      continue;
    }

    const match = freeChildren(parentBrowserId, false)
      .find((node) => normalizeUrl(node.url) === normalizeUrl(bookmark.url));
    if (match) {
      used.add(match.id);
      serverToBrowser[bookmark.id] = match.id;
      firstLinked.add(bookmark.id);
      const differs = match.title !== bookmark.title || normalizeUrl(match.url) !== normalizeUrl(bookmark.url);
      shadow[match.id] = shadowFromLocal(
        match,
        bookmark.id,
        differs ? 0 : (bookmark.updatedAt || 0),
        bookmark.position || 0,
        false,
      );
      if (differs) {
        push.bookmarks.push({
          id: bookmark.id,
          folderId: bookmark.folderId,
          title: match.title || '',
          url: match.url,
          position: match.index || 0,
        });
        remember(bookmark.id);
      }
      continue;
    }

    ops.push({
      type: 'createBookmark',
      parentBrowserId,
      title: bookmark.title,
      url: bookmark.url,
      index: bookmark.position || 0,
      serverId: bookmark.id,
      remoteUpdatedAt: bookmark.updatedAt || 0,
      remotePosition: bookmark.position || 0,
    });
  }

  const localOnly = locals
    .filter((node) => !PROTECTED.has(node.id))
    .sort((a, b) => localDepth(a, localById) - localDepth(b, localById) || a.index - b.index);

  for (const local of localOnly) {
    if (removed.has(local.id)) continue;
    if (Object.values(serverToBrowser).includes(local.id)) continue;
    const parentId = parentServerFromLocal(local);
    if (!parentId) {
      pending += 1;
      continue;
    }
    const id = createId();
    if (local.url) {
      push.bookmarks.push({
        id,
        folderId: parentId,
        title: local.title || '',
        url: local.url,
        position: local.index || 0,
      });
      shadow[local.id] = shadowFromLocal(local, id, 0, local.index || 0, false);
    } else {
      push.folders.push({
        id,
        parentId,
        name: local.title || '',
        position: local.index || 0,
      });
      shadow[local.id] = shadowFromLocal(local, id, 0, local.index || 0, true);
    }
    serverToBrowser[id] = local.id;
    remember(id);
  }

  for (const [browserId, previous] of Object.entries(originalShadow)) {
    if (PROTECTED.has(browserId) || previous.special) continue;
    if (removed.has(browserId) || localById.has(browserId)) continue;
    if (previous.isFolder) push.deleteFolderIds.push(previous.serverId);
    else push.deleteBookmarkIds.push(previous.serverId);
    delete shadow[browserId];
    delete serverToBrowser[previous.serverId];
    remember(previous.serverId);
  }

  const groups = new Map();
  function addRemoteChild(parentServerId, item, updatedAt) {
    const parentBrowserId = serverToBrowser[parentServerId];
    const browserId = serverToBrowser[item.id];
    if (!parentBrowserId || !browserId || removed.has(browserId)) return;
    if (!groups.has(parentBrowserId)) groups.set(parentBrowserId, []);
    groups.get(parentBrowserId).push({
      browserId,
      serverId: item.id,
      position: item.position || 0,
      updatedAt: updatedAt || 0,
    });
  }
  for (const folder of liveFolders) addRemoteChild(folder.parentId, folder, folder.updatedAt);
  for (const bookmark of bookmarks) {
    if (!bookmark.deletedAt) addRemoteChild(bookmark.folderId, bookmark, bookmark.updatedAt);
  }

  for (const [parentBrowserId, items] of groups) {
    items.sort((a, b) => a.position - b.position || a.browserId.localeCompare(b.browserId));
    const desired = items.map((item) => item.browserId);
    const localKids = locals
      .filter((node) => node.parentId === parentBrowserId && !removed.has(node.id))
      .sort((a, b) => a.index - b.index);
    const createsHere = ops.some((op) => (
      (op.type === 'createFolder' || op.type === 'createBookmark') && op.parentBrowserId === parentBrowserId
    ));
    if (createsHere) continue;
    if (localKids.some((node) => !desired.includes(node.id))) continue;
    if (localKids.length !== desired.length) continue;
    const sameOrder = localKids.every((node, index) => node.id === desired[index]);
    if (sameOrder) {
      for (const item of items) {
        if (shadow[item.browserId] && !pushed.has(item.serverId)) {
          shadow[item.browserId].remotePosition = item.position;
        }
      }
      continue;
    }

    const localDirty = items.some((item) => {
      const local = localById.get(item.browserId);
      return isDirty(local, originalShadow[item.browserId]);
    });
    const fresh = items.some((item) => firstLinked.has(item.serverId) || !originalShadow[item.browserId]);
    if (localDirty || fresh || items.some((item) => pushed.has(item.serverId))) {
      for (const item of items) {
        const local = localById.get(item.browserId);
        if (!local || !shadow[item.browserId]) continue;
        const payload = shadow[item.browserId].isFolder
          ? { id: item.serverId, parentId: parentServerFromLocal(local), name: local.title || '', position: local.index || 0 }
          : null;
        if (payload) {
          const existing = push.folders.find((folder) => folder.id === item.serverId);
          if (existing) existing.position = local.index || 0;
          else push.folders.push(payload);
        } else if (local.url) {
          const existing = push.bookmarks.find((bookmark) => bookmark.id === item.serverId);
          const next = {
            id: item.serverId,
            folderId: parentServerFromLocal(local),
            title: local.title || '',
            url: local.url,
            position: local.index || 0,
          };
          if (existing) Object.assign(existing, next);
          else push.bookmarks.push(next);
        }
        shadow[item.browserId].index = local.index;
        shadow[item.browserId].remotePosition = local.index || 0;
        remember(item.serverId);
      }
      continue;
    }

    const remoteNewer = items.some((item) => {
      const previous = originalShadow[item.browserId];
      if (!previous) return false;
      return (item.updatedAt || 0) > (previous.remoteUpdatedAt || 0)
        || (previous.remotePosition ?? previous.index) !== item.position;
    });
    if (!remoteNewer) continue;
    ops.push({ type: 'reorder', parentBrowserId, orderedBrowserIds: desired });
    desired.forEach((browserId, index) => {
      const item = items[index];
      if (!shadow[browserId]) return;
      shadow[browserId].index = index;
      shadow[browserId].parentBrowserId = parentBrowserId;
      shadow[browserId].remotePosition = item.position;
      shadow[browserId].remoteUpdatedAt = Math.max(shadow[browserId].remoteUpdatedAt || 0, item.updatedAt || 0);
    });
  }

  return {
    ops,
    push,
    nextState: { shadow, serverToBrowser },
    pending,
  };
}
