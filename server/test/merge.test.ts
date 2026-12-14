import assert from 'node:assert/strict';
import test from 'node:test';
import { planReconcile as planReconcileRaw, pushIsEmpty } from '../../extension/merge.js';

const planReconcile = planReconcileRaw as (input: any) => any;

function roots(updatedAt: any = 1) {
  return [
    { id: 'toolbar', parentId: null, name: '书签栏', position: 0, special: 'toolbar', updatedAt, deletedAt: null },
    { id: 'other', parentId: null, name: '其他书签', position: 1, special: 'other', updatedAt, deletedAt: null },
    { id: 'mobile', parentId: null, name: '移动书签', position: 2, special: 'mobile', updatedAt, deletedAt: null },
  ];
}

function localRoots() {
  return [
    { id: '1', parentId: '0', title: '书签栏', url: null, index: 0 },
    { id: '2', parentId: '0', title: '其他书签', url: null, index: 1 },
    { id: '3', parentId: '0', title: '移动书签', url: null, index: 2 },
  ];
}

let seq = 0;
const createId = () => `new-${seq += 1}`;

test('pushes local folders and bookmarks when the server only has roots', () => {
  seq = 0;
  const localNodes = [
    ...localRoots(),
    { id: 'f', parentId: '1', title: '开发', url: null, index: 0 },
    { id: 'b', parentId: 'f', title: '文档', url: 'https://example.com', index: 0 },
  ];
  const plan = planReconcile({
    localNodes,
    remote: { folders: roots(), bookmarks: [] },
    state: {},
    createId,
  });
  assert.equal(plan.ops.length, 0);
  assert.equal(plan.push.folders.length, 1);
  assert.equal(plan.push.folders[0].name, '开发');
  assert.equal(plan.push.folders[0].parentId, 'toolbar');
  assert.equal(plan.push.bookmarks.length, 1);
  assert.equal(plan.push.bookmarks[0].folderId, plan.push.folders[0].id);
  assert.equal(plan.pending, 0);
});

test('creates chrome nodes for remote-only bookmarks', () => {
  const plan = planReconcile({
    localNodes: localRoots(),
    remote: {
      folders: [
        ...roots(),
        { id: 'fold', parentId: 'toolbar', name: '阅读', position: 0, special: null, updatedAt: 5, deletedAt: null },
      ],
      bookmarks: [
        { id: 'bm', folderId: 'fold', title: '文章', url: 'https://example.com/p', position: 0, updatedAt: 5, deletedAt: null },
      ],
    },
    state: {},
    createId,
  });
  assert.equal(plan.ops.some((op: any) => op.type === 'createFolder' && op.serverId === 'fold'), true);
  assert.equal(plan.ops.some((op: any) => op.type === 'createBookmark'), false);
  assert.ok(plan.pending >= 1);
});

test('second pass creates the nested bookmark after the folder exists', () => {
  const first = planReconcile({
    localNodes: localRoots(),
    remote: {
      folders: [
        ...roots(),
        { id: 'fold', parentId: 'toolbar', name: '阅读', position: 0, special: null, updatedAt: 5, deletedAt: null },
      ],
      bookmarks: [
        { id: 'bm', folderId: 'fold', title: '文章', url: 'https://example.com/p', position: 0, updatedAt: 5, deletedAt: null },
      ],
    },
    state: {},
    createId,
  });
  const state = structuredClone(first.nextState);
  const create = first.ops.find((op: any) => op.type === 'createFolder');
  state.serverToBrowser[create.serverId] = 'local-fold';
  state.shadow['local-fold'] = {
    serverId: create.serverId,
    title: create.title,
    url: null,
    parentBrowserId: create.parentBrowserId,
    index: 0,
    remotePosition: 0,
    isFolder: true,
    remoteUpdatedAt: create.remoteUpdatedAt,
    special: null,
  };
  const localNodes = [
    ...localRoots(),
    { id: 'local-fold', parentId: '1', title: '阅读', url: null, index: 0 },
  ];
  const second = planReconcile({
    localNodes,
    remote: {
      folders: [
        ...roots(),
        { id: 'fold', parentId: 'toolbar', name: '阅读', position: 0, special: null, updatedAt: 5, deletedAt: null },
      ],
      bookmarks: [
        { id: 'bm', folderId: 'fold', title: '文章', url: 'https://example.com/p', position: 0, updatedAt: 5, deletedAt: null },
      ],
    },
    state,
    createId,
  });
  assert.equal(second.ops.some((op: any) => op.type === 'createBookmark' && op.serverId === 'bm'), true);
  assert.equal(second.ops.some((op: any) => op.type === 'createFolder'), false);
});

test('links matching folders and bookmarks without duplicating them', () => {
  const plan = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'f', parentId: '1', title: '开发', url: null, index: 0 },
      { id: 'b', parentId: 'f', title: '文档', url: 'https://example.com/docs', index: 0 },
    ],
    remote: {
      folders: [
        ...roots(),
        { id: 'fold', parentId: 'toolbar', name: '开发', position: 0, special: null, updatedAt: 4, deletedAt: null },
      ],
      bookmarks: [
        { id: 'bm', folderId: 'fold', title: '文档', url: 'https://example.com/docs', position: 0, updatedAt: 4, deletedAt: null },
      ],
    },
    state: {},
    createId,
  });
  assert.equal(plan.ops.length, 0);
  assert.equal(pushIsEmpty(plan.push), true);
  assert.equal(plan.nextState.serverToBrowser.fold, 'f');
  assert.equal(plan.nextState.serverToBrowser.bm, 'b');
});

test('local title edits are pushed and then stay quiet', () => {
  const baseState = {
    shadow: {
      1: { serverId: 'toolbar', title: '书签栏', url: null, parentBrowserId: '0', index: 0, remotePosition: 0, isFolder: true, remoteUpdatedAt: 1, special: 'toolbar' },
      f: { serverId: 'fold', title: '开发', url: null, parentBrowserId: '1', index: 0, remotePosition: 0, isFolder: true, remoteUpdatedAt: 4, special: null },
    },
    serverToBrowser: { toolbar: '1', other: '2', mobile: '3', fold: 'f' },
  };
  const remote = {
    folders: [
      ...roots(),
      { id: 'fold', parentId: 'toolbar', name: '开发', position: 0, special: null, updatedAt: 4, deletedAt: null },
    ],
    bookmarks: [],
  };
  const localNodes = [
    ...localRoots(),
    { id: 'f', parentId: '1', title: '工程', url: null, index: 0 },
  ];
  const plan = planReconcile({ localNodes, remote, state: baseState, createId });
  assert.equal(plan.push.folders.some((folder: any) => folder.id === 'fold' && folder.name === '工程'), true);
  assert.equal(plan.ops.length, 0);

  const state = structuredClone(plan.nextState);
  state.shadow.f.remoteUpdatedAt = 9;
  state.shadow.f.remotePosition = 0;
  const remote2 = {
    folders: [
      ...roots(),
      { id: 'fold', parentId: 'toolbar', name: '工程', position: 0, special: null, updatedAt: 9, deletedAt: null },
    ],
    bookmarks: [],
  };
  const again = planReconcile({ localNodes, remote: remote2, state, createId });
  assert.equal(again.ops.length, 0);
  assert.equal(pushIsEmpty(again.push), true);
});

test('remote title edits become chrome updates', () => {
  const state = {
    shadow: {
      f: { serverId: 'fold', title: '开发', url: null, parentBrowserId: '1', index: 0, remotePosition: 0, isFolder: true, remoteUpdatedAt: 4, special: null },
    },
    serverToBrowser: { toolbar: '1', fold: 'f' },
  };
  const plan = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'f', parentId: '1', title: '开发', url: null, index: 0 },
    ],
    remote: {
      folders: [
        ...roots(),
        { id: 'fold', parentId: 'toolbar', name: '编程', position: 0, special: null, updatedAt: 8, deletedAt: null },
      ],
      bookmarks: [],
    },
    state,
    createId,
  });
  assert.equal(plan.ops.some((op: any) => op.type === 'update' && op.title === '编程'), true);
  assert.equal(pushIsEmpty(plan.push), true);
});

test('local deletes are pushed and remote deletes remove chrome nodes', () => {
  const state = {
    shadow: {
      b: { serverId: 'bm', title: '文档', url: 'https://example.com', parentBrowserId: '1', index: 0, remotePosition: 0, isFolder: false, remoteUpdatedAt: 3, special: null },
    },
    serverToBrowser: { toolbar: '1', bm: 'b' },
  };
  const removedLocally = planReconcile({
    localNodes: localRoots(),
    remote: {
      folders: roots(),
      bookmarks: [
        { id: 'bm', folderId: 'toolbar', title: '文档', url: 'https://example.com', position: 0, updatedAt: 3, deletedAt: null },
      ],
    },
    state,
    createId,
  });
  assert.deepEqual(removedLocally.push.deleteBookmarkIds, ['bm']);

  const removedRemotely = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'b', parentId: '1', title: '文档', url: 'https://example.com', index: 0 },
    ],
    remote: {
      folders: roots(),
      bookmarks: [
        { id: 'bm', folderId: 'toolbar', title: '文档', url: 'https://example.com', position: 0, updatedAt: 6, deletedAt: 6 },
      ],
    },
    state,
    createId,
  });
  assert.equal(removedRemotely.ops.some((op: any) => op.type === 'remove' && op.browserId === 'b'), true);
});

test('remote reorder is applied when the browser copy is clean', () => {
  const state = {
    shadow: {
      a: { serverId: 'ba', title: 'A', url: 'https://example.com/a', parentBrowserId: '1', index: 0, remotePosition: 0, isFolder: false, remoteUpdatedAt: 2, special: null },
      b: { serverId: 'bb', title: 'B', url: 'https://example.com/b', parentBrowserId: '1', index: 1, remotePosition: 1, isFolder: false, remoteUpdatedAt: 2, special: null },
    },
    serverToBrowser: { toolbar: '1', ba: 'a', bb: 'b' },
  };
  const plan = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'a', parentId: '1', title: 'A', url: 'https://example.com/a', index: 0 },
      { id: 'b', parentId: '1', title: 'B', url: 'https://example.com/b', index: 1 },
    ],
    remote: {
      folders: roots(),
      bookmarks: [
        { id: 'ba', folderId: 'toolbar', title: 'A', url: 'https://example.com/a', position: 1, updatedAt: 7, deletedAt: null },
        { id: 'bb', folderId: 'toolbar', title: 'B', url: 'https://example.com/b', position: 0, updatedAt: 7, deletedAt: null },
      ],
    },
    state,
    createId,
  });
  const reorder = plan.ops.find((op: any) => op.type === 'reorder');
  assert.ok(reorder);
  assert.deepEqual(reorder.orderedBrowserIds, ['b', 'a']);
});

test('MarkStack-only bookmarks are not created in the browser and are not deleted for being absent', () => {
  const remote = {
    folders: roots(),
    bookmarks: [
      { id: 'web-only', folderId: 'toolbar', title: '只在网页', url: 'https://example.com/only', position: 0, updatedAt: 4, deletedAt: null, browserSync: false },
      { id: 'synced', folderId: 'toolbar', title: '浏览器里也有', url: 'https://example.com/both', position: 1, updatedAt: 4, deletedAt: null, browserSync: true },
    ],
  };
  const localNodes = [
    ...localRoots(),
    { id: 'chrome-both', parentId: '1', title: '浏览器里也有', url: 'https://example.com/both', index: 0 },
  ];
  const state = {
    shadow: {
      'chrome-both': { serverId: 'synced', title: '浏览器里也有', url: 'https://example.com/both', parentBrowserId: '1', index: 0, remotePosition: 1, isFolder: false, remoteUpdatedAt: 4, special: null },
    },
    serverToBrowser: { toolbar: '1', synced: 'chrome-both' },
  };
  const plan = planReconcile({ localNodes, remote, state, createId });
  assert.equal(plan.ops.some((op: any) => op.type === 'createBookmark'), false);
  assert.equal(plan.ops.some((op: any) => op.type === 'remove'), false);
  assert.equal(plan.push.deleteBookmarkIds.includes('web-only'), false);
  assert.equal(plan.push.bookmarks.some((item: any) => item.id === 'web-only'), false);
});

test('turning browser sync back on creates the bookmark without touching a different Chrome copy', () => {
  const plan = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'chrome-other', parentId: '1', title: '另一条', url: 'https://example.com/other', index: 0 },
    ],
    remote: {
      folders: roots(),
      bookmarks: [
        { id: 'web-only', folderId: 'toolbar', title: '只在网页', url: 'https://example.com/only', position: 0, updatedAt: 9, deletedAt: null, browserSync: true },
        { id: 'synced', folderId: 'toolbar', title: '另一条', url: 'https://example.com/other', position: 1, updatedAt: 4, deletedAt: null, browserSync: true },
      ],
    },
    state: {
      shadow: {
        'chrome-other': { serverId: 'synced', title: '另一条', url: 'https://example.com/other', parentBrowserId: '1', index: 0, remotePosition: 1, isFolder: false, remoteUpdatedAt: 4, special: null },
      },
      serverToBrowser: { toolbar: '1', synced: 'chrome-other' },
    },
    createId,
  });
  assert.equal(plan.ops.some((op: any) => op.type === 'createBookmark' && op.serverId === 'web-only' && op.url === 'https://example.com/only'), true);
  assert.equal(plan.ops.some((op: any) => op.type === 'remove' && op.browserId === 'chrome-other'), false);
});

test('a dirty local reorder wins over the server', () => {
  const state = {
    shadow: {
      a: { serverId: 'ba', title: 'A', url: 'https://example.com/a', parentBrowserId: '1', index: 0, remotePosition: 0, isFolder: false, remoteUpdatedAt: 2, special: null },
      b: { serverId: 'bb', title: 'B', url: 'https://example.com/b', parentBrowserId: '1', index: 1, remotePosition: 1, isFolder: false, remoteUpdatedAt: 2, special: null },
    },
    serverToBrowser: { toolbar: '1', ba: 'a', bb: 'b' },
  };
  const plan = planReconcile({
    localNodes: [
      ...localRoots(),
      { id: 'b', parentId: '1', title: 'B', url: 'https://example.com/b', index: 0 },
      { id: 'a', parentId: '1', title: 'A', url: 'https://example.com/a', index: 1 },
    ],
    remote: {
      folders: roots(),
      bookmarks: [
        { id: 'ba', folderId: 'toolbar', title: 'A', url: 'https://example.com/a', position: 0, updatedAt: 2, deletedAt: null },
        { id: 'bb', folderId: 'toolbar', title: 'B', url: 'https://example.com/b', position: 1, updatedAt: 2, deletedAt: null },
      ],
    },
    state,
    createId,
  });
  assert.equal(plan.ops.some((op: any) => op.type === 'reorder'), false);
  const positions = Object.fromEntries(plan.push.bookmarks.map((bookmark: any) => [bookmark.id, bookmark.position]));
  assert.equal(positions.bb, 0);
  assert.equal(positions.ba, 1);
});
