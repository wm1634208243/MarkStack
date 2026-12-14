import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.ts';

async function start() {
  const dataDir: any = await mkdtemp(path.join(tmpdir(), 'markstack-'));
  const { server } = createApp({
    dataDir,
    rateLimit: false,
    staticDir: '/tmp/markstack-no-static',
    password: 'bootstrap-test-pass',
  });
  await new Promise((resolve: any) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('服务器没有监听端口');
  const port = address.port;
  return {
    dataDir,
    base: `http://127.0.0.1:${port}`,
    async stop() {
      await new Promise((resolve: any, reject: any) => server.close((error: any) => (error ? reject(error) : resolve())));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function login(base: any) {
  const response: any = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'bootstrap-test-pass', client: 'extension' }),
  });
  const body: any = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.user.mustChangePassword, true);
  assert.ok(body.token);
  const changed: any = await fetch(`${base}/api/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${body.token}` },
    body: JSON.stringify({ currentPassword: 'bootstrap-test-pass', newPassword: 'changed-test-pass' }),
  });
  assert.equal(changed.status, 200);
  return body.token;
}

function authed(token: any, extra: any = {}) {
  return {
    ...extra,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(extra.headers || {}),
    },
  };
}

test('health, auth, bookmarks, notes, fuzzy search, import, and sync', async () => {
  const app: any = await start();
  try {
    const health: any = await fetch(`${app.base}/api/health`);
    assert.equal((await health.json()).name, 'MarkStack');

    const denied: any = await fetch(`${app.base}/api/bookmarks`);
    assert.equal(denied.status, 401);

    const token: any = await login(app.base);
    const folders: any = await (await fetch(`${app.base}/api/folders`, authed(token))).json();
    const toolbar = folders.find((folder: any) => folder.special === 'toolbar');
    assert.ok(toolbar);

    const createdFolder: any = await (await fetch(`${app.base}/api/folders`, authed(token, {
      method: 'POST',
      body: JSON.stringify({ parentId: toolbar.id, name: '开发' }),
    }))).json();
    assert.equal(createdFolder.name, '开发');

    const bookmarkRes: any = await fetch(`${app.base}/api/bookmarks`, authed(token, {
      method: 'POST',
      body: JSON.stringify({
        folderId: createdFolder.id,
        title: '设计资料收藏',
        url: 'example.com/design',
        description: '每周阅读',
        note: '附在书签上的备忘',
        tags: ['设计', '阅读'],
      }),
    }));
    const bookmark: any = await bookmarkRes.json();
    assert.equal(bookmarkRes.status, 200, JSON.stringify(bookmark));
    assert.equal(bookmark.url, 'https://example.com/design');
    assert.deepEqual(bookmark.tags, ['设计', '阅读']);

    const notebooks: any = await (await fetch(`${app.base}/api/notebooks`, authed(token))).json();
    const noteRes: any = await fetch(`${app.base}/api/notes`, authed(token, {
      method: 'POST',
      body: JSON.stringify({
        notebookId: notebooks[0].id,
        title: '设计资料笔记',
        content: '# 备忘\n\n和书签一起检索这些设计资料。',
      }),
    }));
    assert.equal(noteRes.status, 200);
    const note: any = await noteRes.json();
    assert.equal(note.title, '设计资料笔记');

    const search: any = await (await fetch(`${app.base}/api/search?q=${encodeURIComponent('资设')}`, authed(token))).json();
    const kinds = new Set(search.results.map((hit: any) => hit.kind));
    assert.equal(kinds.has('bookmark'), true, JSON.stringify(search.results));
    assert.equal(kinds.has('note'), true, JSON.stringify(search.results));

    const typo: any = await (await fetch(`${app.base}/api/search?q=${encodeURIComponent('书千')}`, authed(token))).json();
    assert.equal(typo.results.some((hit: any) => hit.kind === 'bookmark'), true, JSON.stringify(typo.results));
    const miss: any = await (await fetch(`${app.base}/api/search?q=${encodeURIComponent('xyzq')}`, authed(token))).json();
    assert.equal(miss.results.length, 0);

    const attached: any = await (await fetch(`${app.base}/api/search?q=${encodeURIComponent('备忘')}`, authed(token))).json();
    assert.equal(attached.results.some((hit: any) => hit.kind === 'bookmark'), true);
    assert.equal(attached.results.some((hit: any) => hit.kind === 'note'), true);

    const imported: any = await (await fetch(`${app.base}/api/import/html`, authed(token, {
      method: 'POST',
      body: JSON.stringify({
        html: `<DL><p>
          <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>
          <DL><p>
            <DT><A HREF="https://example.com/imported" TAGS="导入">导入的页面</A>
            <DD>来自浏览器导出
          </DL><p>
        </DL>`,
      }),
    }))).json();
    assert.equal(imported.bookmarksCreated, 1);
    const bookmarks: any = await (await fetch(`${app.base}/api/bookmarks`, authed(token))).json();
    const importedBookmark = bookmarks.find((item: any) => item.url === 'https://example.com/imported');
    assert.equal(importedBookmark.folderId, toolbar.id);
    assert.equal(importedBookmark.description, '来自浏览器导出');
    assert.deepEqual(importedBookmark.tags, ['导入']);

    const snapshot: any = await (await fetch(`${app.base}/api/sync/snapshot`, authed(token))).json();
    assert.ok(snapshot.folders.some((folder: any) => folder.special === 'toolbar'));
    const pushed: any = await (await fetch(`${app.base}/api/sync/push`, authed(token, {
      method: 'POST',
      body: JSON.stringify({
        folders: [{ id: 'folder-sync-1', parentId: toolbar.id, name: '同步夹', position: 3 }],
        bookmarks: [{
          id: 'bookmark-sync-1',
          folderId: 'folder-sync-1',
          title: '同步来的链接',
          url: 'https://example.com/sync',
          position: 0,
        }],
      }),
    }))).json();
    assert.equal(pushed.folders[0].name, '同步夹');
    assert.equal(pushed.bookmarks[0].url, 'https://example.com/sync');

    await fetch(`${app.base}/api/bookmarks/bookmark-sync-1`, authed(token, {
      method: 'PATCH',
      body: JSON.stringify({ description: '服务器备注', note: '不要被同步清掉' }),
    }));
    await fetch(`${app.base}/api/sync/push`, authed(token, {
      method: 'POST',
      body: JSON.stringify({
        bookmarks: [{
          id: 'bookmark-sync-1',
          folderId: 'folder-sync-1',
          title: '同步后的新标题',
          url: 'https://example.com/sync',
          position: 0,
        }],
      }),
    }));
    const bookmarkList = await (await fetch(`${app.base}/api/bookmarks`, authed(token))).json() as any[];
    const after: any = bookmarkList.find((item: any) => item.id === 'bookmark-sync-1');
    assert.equal(after.title, '同步后的新标题');
    assert.equal(after.description, '服务器备注');
    assert.equal(after.note, '不要被同步清掉');

    await fetch(`${app.base}/api/sync/push`, authed(token, {
      method: 'POST',
      body: JSON.stringify({ deleteBookmarkIds: ['bookmark-sync-1'], deleteFolderIds: ['folder-sync-1'] }),
    }));
    const tombstone: any = await (await fetch(`${app.base}/api/sync/snapshot`, authed(token))).json();
    const gone = tombstone.bookmarks.find((item: any) => item.id === 'bookmark-sync-1');
    assert.ok(gone.deletedAt);
    const goneFolder = tombstone.folders.find((item: any) => item.id === 'folder-sync-1');
    assert.ok(goneFolder.deletedAt);

    const wrong: any = await fetch(`${app.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'nope' }),
    });
    assert.equal(wrong.status, 401);

    const me: any = await (await fetch(`${app.base}/api/auth/me`, authed(token))).json();
    assert.equal(me.mustChangePassword, false);
  } finally {
    await app.stop();
  }
});
