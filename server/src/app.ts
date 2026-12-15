import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer } from 'node:http';
import { zipExtensionDirectory } from './extensionZip.ts';
import { requestUpgrade, upgradeStatus } from './upgrade.ts';
import {
  changePassword,
  ensureDefaultUser,
  listSessions,
  login,
  logout,
  requestToken,
  sessionKindFromToken,
  revokeExtensionSessions,
  revokeSession,
  userFromToken,
} from './auth.ts';
import {
  addListItem,
  applyImport,
  applySyncPush,
  buildSearchDocs,
  createBookmark,
  createFolder,
  createList,
  createNote,
  createNotebook,
  listBookmarks,
  listFolders,
  listLists,
  listNotebooks,
  listNotes,
  listTags,
  openDatabase,
  removeBookmark,
  removeFolder,
  removeList,
  removeListItem,
  removeNote,
  removeNotebook,
  syncSnapshot,
  updateBookmark,
  updateFolder,
  updateList,
  updateNote,
  updateNotebook,
} from './db.ts';
import { HttpError } from './errors.ts';
import {
  activeThemeId,
  archiveBookmark,
  checkLinks,
  createTheme,
  deleteTheme,
  exportBackup,
  exportBookmarksHtml,
  exportNotesMarkdown,
  findDuplicates,
  listCustomThemes,
  listNoteVersions,
  listTrash,
  mergeBookmarks,
  purgeBookmark,
  purgeNote,
  readArchive,
  restoreBackup,
  restoreBookmark,
  restoreNote,
  restoreNoteVersion,
  setActiveTheme,
  updateTheme,
} from './features.ts';
import { parseBookmarkHtml } from './importHtml.ts';
import { searchDocuments } from './search.ts';
import { applySecurityHeaders } from './security.ts';

function send(handler: any) {
  return (req: any, res: any, next: any) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .then((body: any) => {
        if (body !== undefined && !res.headersSent) res.json(body);
      })
      .catch(next);
  };
}

export function createApp(options: any = {}) {
  const dataDir = options.dataDir || path.join(process.cwd(), 'data');
  const username = options.username || process.env.MARKSTACK_USERNAME || 'admin';
  const suppliedPassword = options.password || process.env.MARKSTACK_PASSWORD || '';
  const rateLimit = options.rateLimit !== false;
  const staticDir = options.staticDir;
  if (staticDir) {
    const resolvedStatic = path.resolve(staticDir);
    const resolvedData = path.resolve(dataDir);
    if (resolvedStatic === resolvedData || resolvedStatic.startsWith(`${resolvedData}${path.sep}`)) {
      throw new Error('不能把数据目录当作网页目录');
    }
  }
  const db = openDatabase(dataDir);
  const initialPassword = ensureDefaultUser(db, username, suppliedPassword);

  const app = express();
  app.disable('x-powered-by');
  app.use((req: any, res: any, next: any) => {
    applySecurityHeaders(res);
    const origin = String(req.headers.origin || '');
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '20mb' }));

  const failures = new Map();
  function tooMany(ip: any) {
    if (!rateLimit) return false;
    const row = failures.get(ip);
    return Boolean(row && row.resetAt > Date.now() && row.count >= 8);
  }
  function markFailure(ip: any) {
    if (!rateLimit) return;
    const now = Date.now();
    const row = failures.get(ip);
    if (!row || row.resetAt <= now) failures.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
    else row.count += 1;
  }

  function requireWeb(req: any, res: any, next: any) {
    requireAuth(req, res, (error: any) => {
      if (error) return next(error);
      if (sessionKindFromToken(db, req.sessionToken) !== 'web') {
        return next(new HttpError(403, '只有网页登录可以检查或开始升级', 'web_session_required'));
      }
      next();
    });
  }

  function requireAuth(req: any, _res: any, next: any) {
    const token = requestToken(req);
    const user = userFromToken(db, token);
    if (!user) return next(new HttpError(401, '请先登录', 'unauthorized'));
    req.user = user;
    req.sessionToken = token;
    const setupOnly = req.path === '/api/auth/me' || req.path === '/api/auth/password' || req.path === '/api/auth/logout';
    if (user.mustChangePassword && !setupOnly) {
      return next(new HttpError(403, '请先修改初始密码', 'password_change_required'));
    }
    next();
  }

  function sessionCookie(req: any, token: string, maxAge: number) {
    const secure = process.env.COOKIE_SECURE === '1';
    return [
      `markstack_session=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      `Max-Age=${maxAge}`,
      secure ? 'Secure' : '',
    ].filter(Boolean).join('; ');
  }

  app.get('/api/health', (_req: any, res: any) => {
    res.json({ ok: true, name: 'MarkStack' });
  });

  app.post('/api/auth/login', send((req: any, res: any) => {
    const ip = req.ip || req.socket?.remoteAddress || 'local';
    if (tooMany(ip)) throw new HttpError(429, '尝试次数太多，请稍后再试');
    const kind = req.body?.client === 'extension' ? 'extension' : 'web';
    const result = login(db, req.body?.username, req.body?.password, kind);
    if (!result) {
      markFailure(ip);
      throw new HttpError(401, '用户名或密码不正确', 'unauthorized');
    }
    failures.delete(ip);
    if (kind === 'web') {
      res.append('Set-Cookie', sessionCookie(req, result.token, 30 * 24 * 60 * 60));
      return { user: result.user };
    }
    return { user: result.user, token: result.token };
  }));

  app.post('/api/auth/logout', send((req: any, res: any) => {
    logout(db, requestToken(req));
    res.append('Set-Cookie', sessionCookie(req, '', 0));
    return { ok: true };
  }));

  app.get('/api/auth/me', requireAuth, send((req: any) => req.user));

  app.post('/api/auth/password', requireAuth, send((req: any) => {
    const user = changePassword(db, req.user.id, req.body?.currentPassword, req.body?.newPassword, req.sessionToken);
    rmSync(path.join(dataDir, 'initial-password.txt'), { force: true });
    return user;
  }));

  app.get('/api/auth/sessions', requireAuth, send((req: any) => (
    listSessions(db, req.user.id, req.sessionToken)
  )));
  app.delete('/api/auth/sessions/:id', requireAuth, send((req: any) => revokeSession(db, req.user.id, req.params.id)));
  app.post('/api/auth/revoke-extensions', requireAuth, send((req: any) => revokeExtensionSessions(db, req.user.id)));

  app.get('/api/folders', requireAuth, send(() => listFolders(db)));
  app.post('/api/folders', requireAuth, send((req: any) => createFolder(db, req.body || {})));
  app.patch('/api/folders/:id', requireAuth, send((req: any) => updateFolder(db, req.params.id, req.body || {})));
  app.delete('/api/folders/:id', requireAuth, send((req: any) => removeFolder(db, req.params.id)));

  app.get('/api/bookmarks', requireAuth, send(() => listBookmarks(db)));
  app.post('/api/bookmarks', requireAuth, send((req: any) => createBookmark(db, req.body || {})));
  app.patch('/api/bookmarks/:id', requireAuth, send((req: any) => updateBookmark(db, req.params.id, req.body || {})));
  app.delete('/api/bookmarks/:id', requireAuth, send((req: any) => removeBookmark(db, req.params.id)));

  app.get('/api/tags', requireAuth, send(() => listTags(db)));
  app.get('/api/lists', requireAuth, send(() => listLists(db)));
  app.post('/api/lists', requireAuth, send((req: any) => createList(db, req.body || {})));
  app.patch('/api/lists/:id', requireAuth, send((req: any) => updateList(db, req.params.id, req.body || {})));
  app.delete('/api/lists/:id', requireAuth, send((req: any) => removeList(db, req.params.id)));
  app.post('/api/lists/:id/items', requireAuth, send((req: any) => addListItem(db, req.params.id, req.body?.bookmarkId)));
  app.delete('/api/lists/:id/items/:bookmarkId', requireAuth, send((req: any) => (
    removeListItem(db, req.params.id, req.params.bookmarkId)
  )));

  app.get('/api/notebooks', requireAuth, send(() => listNotebooks(db)));
  app.post('/api/notebooks', requireAuth, send((req: any) => createNotebook(db, req.body || {})));
  app.patch('/api/notebooks/:id', requireAuth, send((req: any) => updateNotebook(db, req.params.id, req.body || {})));
  app.delete('/api/notebooks/:id', requireAuth, send((req: any) => removeNotebook(db, req.params.id)));

  app.get('/api/notes', requireAuth, send(() => listNotes(db)));
  app.post('/api/notes', requireAuth, send((req: any) => createNote(db, req.body || {})));
  app.patch('/api/notes/:id', requireAuth, send((req: any) => updateNote(db, req.params.id, req.body || {})));
  app.delete('/api/notes/:id', requireAuth, send((req: any) => removeNote(db, req.params.id)));

  app.get('/api/search', requireAuth, send((req: any) => {
    const query = String(req.query.q || '');
    if (query.length > 200) throw new HttpError(400, '搜索词太长');
    return { query, results: searchDocuments(query, buildSearchDocs(db)) };
  }));

  app.post('/api/import/html', requireAuth, send((req: any) => {
    const html = req.body?.html;
    if (typeof html !== 'string' || !html.trim()) throw new HttpError(400, '没有可导入的书签文件');
    if (html.length > 15_000_000) throw new HttpError(400, '书签文件太大');
    return applyImport(db, parseBookmarkHtml(html));
  }));

  app.get('/api/sync/snapshot', requireAuth, send(() => syncSnapshot(db)));
  app.post('/api/sync/push', requireAuth, send((req: any) => applySyncPush(db, req.body || {})));

  app.get('/api/trash', requireAuth, send(() => listTrash(db)));
  app.post('/api/trash/bookmarks/:id/restore', requireAuth, send((req: any) => restoreBookmark(db, req.params.id)));
  app.delete('/api/trash/bookmarks/:id', requireAuth, send((req: any) => purgeBookmark(db, req.params.id)));
  app.post('/api/trash/notes/:id/restore', requireAuth, send((req: any) => restoreNote(db, req.params.id)));
  app.delete('/api/trash/notes/:id', requireAuth, send((req: any) => purgeNote(db, req.params.id)));

  app.get('/api/notes/:id/versions', requireAuth, send((req: any) => listNoteVersions(db, req.params.id)));
  app.post('/api/notes/:id/versions/:versionId/restore', requireAuth, send((req: any) => (
    restoreNoteVersion(db, req.params.id, req.params.versionId)
  )));

  app.get('/api/maintenance/duplicates', requireAuth, send(() => findDuplicates(db)));
  app.post('/api/maintenance/merge', requireAuth, send((req: any) => mergeBookmarks(db, req.body?.keepId, req.body?.dropIds || [])));
  app.post('/api/maintenance/check-links', requireAuth, send((req: any) => checkLinks(db, req.body?.ids)));
  app.post('/api/bookmarks/:id/archive', requireAuth, send((req: any) => archiveBookmark(db, req.params.id)));
  app.get('/api/bookmarks/:id/archive', requireAuth, send((req: any) => readArchive(db, req.params.id)));

  app.get('/api/themes', requireAuth, send(() => ({ themeId: activeThemeId(db), themes: listCustomThemes(db) })));
  app.post('/api/themes', requireAuth, send((req: any) => createTheme(db, req.body || {}, req.user.id)));
  app.patch('/api/themes/:id', requireAuth, send((req: any) => updateTheme(db, req.params.id, req.body || {})));
  app.delete('/api/themes/:id', requireAuth, send((req: any) => deleteTheme(db, req.params.id)));
  app.put('/api/themes/active', requireAuth, send((req: any) => setActiveTheme(db, req.body?.themeId)));

  app.get('/api/export/backup', requireAuth, send((_req: any, res: any) => {
    res.setHeader('Content-Disposition', 'attachment; filename="markstack-backup.json"');
    return exportBackup(db);
  }));
  app.get('/api/export/bookmarks.html', requireAuth, send((_req: any, res: any) => {
    res.type('text/html; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bookmarks.html"');
    res.send(exportBookmarksHtml(db));
  }));
  app.get('/api/export/notes.md', requireAuth, send((_req: any, res: any) => {
    res.type('text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="notes.md"');
    res.send(exportNotesMarkdown(db));
  }));
  app.post('/api/import/backup', requireAuth, send((req: any) => restoreBackup(db, req.body || {}, req.user.id)));

  app.get('/api/system/upgrade', requireWeb, send(async () => upgradeStatus()));
  app.post('/api/system/upgrade', requireWeb, send(async () => {
    try {
      await requestUpgrade();
    } catch (error: any) {
      throw new HttpError(error.status || 502, error.message || '无法开始升级');
    }
    return { ok: true, message: '升级已开始。服务会短暂中断，数据卷会保留，请稍后刷新页面。' };
  }));

  app.get('/api/extension/package', requireAuth, (_req: any, res: any, next: any) => {
    try {
      const extensionDir = options.extensionDir || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../extension');
      const body = zipExtensionDirectory(extensionDir);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="markstack-extension.zip"');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(body);
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', (_req: any, _res: any, next: any) => next(new HttpError(404, '没有这个接口', 'not_found')));

  if (staticDir && existsSync(path.join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir));
    app.use((req: any, res: any, next: any) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use((error: any, _req: any, res: any, _next: any) => {
    if (error?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'bad_json', message: '请求格式不正确' });
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) console.error('server error', error?.name || 'Error');
    res.status(status).json({
      error: error.code || (status >= 500 ? 'server_error' : 'error'),
      message: status >= 500 ? '服务器出错' : error.message,
    });
  });

  const server = createServer(app);
  return { app, server, db, initialPassword, dataDir, username };
}
