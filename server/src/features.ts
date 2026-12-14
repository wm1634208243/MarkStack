import { HttpError } from './errors.ts';
import { assertId, bump, cleanPosition, transaction } from './db.ts';
import { assertPublicHttpUrl, htmlToText, safeFetch } from './security.ts';

export function normalizeUrl(url: string) {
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

function toolbarId(db: any) {
  return db.prepare(`SELECT id FROM folders WHERE special = 'toolbar' AND deleted_at IS NULL`).get()?.id;
}

export function listTrash(db: any) {
  const folders = db.prepare(`SELECT id, name FROM folders`).all();
  const names = new Map(folders.map((folder: any) => [folder.id, folder.name]));
  const bookmarks = db.prepare(`
    SELECT id, folder_id, title, url, deleted_at FROM bookmarks
    WHERE deleted_at IS NOT NULL AND purged_at IS NULL
    ORDER BY deleted_at DESC
  `).all().map((row: any) => ({
    id: row.id,
    title: row.title,
    url: row.url,
    folderName: names.get(row.folder_id) || '',
    deletedAt: row.deleted_at,
  }));
  const notes = db.prepare(`
    SELECT id, title, deleted_at FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC
  `).all().map((row: any) => ({ id: row.id, title: row.title, deletedAt: row.deleted_at }));
  return { bookmarks, notes };
}

export function restoreBookmark(db: any, id: string) {
  return transaction(db, () => {
    assertId(id);
    const row = db.prepare(`SELECT * FROM bookmarks WHERE id = ?`).get(id);
    if (!row || !row.deleted_at || row.purged_at) throw new HttpError(404, '回收站里没有这本书签');
    const now = Date.now();
    let folderId = row.folder_id;
    let folder = db.prepare(`SELECT * FROM folders WHERE id = ?`).get(folderId);
    if (!folder) {
      folderId = toolbarId(db);
    } else {
      let current = folder;
      const seen = new Set<string>();
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        if (current.deleted_at) {
          db.prepare(`UPDATE folders SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now, current.id);
        }
        current = current.parent_id
          ? db.prepare(`SELECT * FROM folders WHERE id = ?`).get(current.parent_id)
          : null;
      }
    }
    db.prepare(`
      UPDATE bookmarks SET deleted_at = NULL, purged_at = NULL, folder_id = ?, updated_at = ? WHERE id = ?
    `).run(folderId, now, id);
    bump(db);
    return { ok: true };
  });
}

export function purgeBookmark(db: any, id: string) {
  return transaction(db, () => {
    assertId(id);
    const row = db.prepare(`SELECT id FROM bookmarks WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL`).get(id);
    if (!row) throw new HttpError(404, '回收站里没有这本书签');
    const now = Date.now();
    db.prepare(`UPDATE bookmarks SET purged_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
    bump(db);
    return { ok: true };
  });
}

export function restoreNote(db: any, id: string) {
  assertId(id);
  const row = db.prepare(`SELECT id FROM notes WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!row) throw new HttpError(404, '回收站里没有这篇笔记');
  const now = Date.now();
  db.prepare(`UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now, id);
  bump(db);
  return { ok: true };
}

export function purgeNote(db: any, id: string) {
  return transaction(db, () => {
    assertId(id);
    const row = db.prepare(`SELECT id FROM notes WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!row) throw new HttpError(404, '回收站里没有这篇笔记');
    db.prepare(`DELETE FROM note_versions WHERE note_id = ?`).run(id);
    db.prepare(`DELETE FROM notes WHERE id = ?`).run(id);
    bump(db);
    return { ok: true };
  });
}

export function listNoteVersions(db: any, noteId: string) {
  assertId(noteId);
  const note = db.prepare(`SELECT id FROM notes WHERE id = ?`).get(noteId);
  if (!note) throw new HttpError(404, '笔记不存在');
  return db.prepare(`
    SELECT id, title, content, created_at FROM note_versions WHERE note_id = ? ORDER BY created_at DESC
  `).all(noteId).map((row: any) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
  }));
}

export function restoreNoteVersion(db: any, noteId: string, versionId: string) {
  return transaction(db, () => {
    assertId(noteId);
    assertId(versionId);
    const version = db.prepare(`SELECT * FROM note_versions WHERE id = ? AND note_id = ?`).get(versionId, noteId);
    if (!version) throw new HttpError(404, '没有这个版本');
    const now = Date.now();
    db.prepare(`
      UPDATE notes SET title = ?, content = ?, deleted_at = NULL, updated_at = ? WHERE id = ?
    `).run(version.title, version.content, now, noteId);
    db.prepare(`
      INSERT INTO note_versions (id, note_id, title, content, created_at) VALUES (?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), noteId, version.title, version.content, now);
    bump(db);
    return { ok: true, title: version.title, content: version.content, updatedAt: now };
  });
}

export function findDuplicates(db: any) {
  const rows = db.prepare(`
    SELECT id, title, url, folder_id FROM bookmarks WHERE deleted_at IS NULL
  `).all();
  const groups = new Map<string, any[]>();
  for (const row of rows) {
    const key = normalizeUrl(row.url);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({ id: row.id, title: row.title, url: row.url, folderId: row.folder_id });
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function mergeBookmarks(db: any, keepId: string, dropIds: string[]) {
  return transaction(db, () => {
    assertId(keepId);
    const keep = db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(keepId);
    if (!keep) throw new HttpError(404, '要保留的书签不存在');
    const now = Date.now();
    for (const dropId of dropIds || []) {
      if (dropId === keepId) continue;
      assertId(dropId);
      const drop = db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(dropId);
      if (!drop) continue;
      const tags = db.prepare(`
        SELECT tags.name AS name FROM bookmark_tags
        JOIN tags ON tags.id = bookmark_tags.tag_id WHERE bookmark_tags.bookmark_id = ?
      `).all(dropId).map((row: any) => row.name);
      for (const name of tags) {
        let tag = db.prepare(`SELECT id FROM tags WHERE name = ?`).get(name);
        if (!tag) {
          const id = crypto.randomUUID();
          db.prepare(`INSERT INTO tags (id, name) VALUES (?, ?)`).run(id, name);
          tag = { id };
        }
        db.prepare(`INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)`).run(keepId, tag.id);
      }
      const note = String(drop.note || '').length > String(keep.note || '').length ? drop.note : keep.note;
      const description = String(drop.description || '').length > String(keep.description || '').length ? drop.description : keep.description;
      const archive = String(drop.archive_text || '').length > String(keep.archive_text || '').length ? drop.archive_text : keep.archive_text;
      const archivedAt = archive === drop.archive_text ? drop.archived_at : keep.archived_at;
      db.prepare(`
        UPDATE bookmarks SET note = ?, description = ?, archive_text = ?, archived_at = ?, updated_at = ? WHERE id = ?
      `).run(note || '', description || '', archive || '', archivedAt || null, now, keepId);
      db.prepare(`UPDATE bookmarks SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, dropId);
      keep.note = note;
      keep.description = description;
      keep.archive_text = archive;
      keep.archived_at = archivedAt;
    }
    bump(db);
    return { ok: true };
  });
}

export async function checkLinks(db: any, ids?: string[]) {
  const rows = ids?.length
    ? ids.map((id) => db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(assertId(id))).filter(Boolean)
    : db.prepare(`SELECT * FROM bookmarks WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 30`).all();
  const results = [];
  for (const row of rows) {
    const now = Date.now();
    let status = 'ok';
    let error = '';
    try {
      await assertPublicHttpUrl(row.url);
      const { response } = await safeFetch(row.url, { method: 'GET' });
      if ([404, 410, 451].includes(response.status) || response.status >= 500) {
        status = 'broken';
        error = `HTTP ${response.status}`;
      }
    } catch (err: any) {
      status = 'broken';
      error = err instanceof HttpError ? err.message : '无法打开';
    }
    db.prepare(`
      UPDATE bookmarks SET link_status = ?, link_checked_at = ?, link_error = ? WHERE id = ?
    `).run(status, now, error.slice(0, 200), row.id);
    results.push({ id: row.id, linkStatus: status, linkError: error });
  }
  return { checked: results.length, results };
}

export async function archiveBookmark(db: any, id: string) {
  assertId(id);
  const row = db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!row) throw new HttpError(404, '书签不存在');
  await assertPublicHttpUrl(row.url);
  const { response } = await safeFetch(row.url, { method: 'GET' });
  if (!response.ok) throw new HttpError(400, `页面返回 HTTP ${response.status}`);
  const type = response.headers.get('content-type') || '';
  if (type && !/text\/html|text\/plain|application\/xhtml/i.test(type)) {
    throw new HttpError(400, '这个地址不是网页');
  }
  const html = await response.text();
  const text = htmlToText(html);
  if (!text) throw new HttpError(400, '页面里没有可保存的文字');
  const now = Date.now();
  db.prepare(`UPDATE bookmarks SET archive_text = ?, archived_at = ?, updated_at = ? WHERE id = ?`).run(text, now, now, id);
  return { id, archivedAt: now, excerpt: text.slice(0, 280) };
}

export function readArchive(db: any, id: string) {
  assertId(id);
  const row = db.prepare(`SELECT title, archive_text, archived_at FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!row) throw new HttpError(404, '书签不存在');
  return { title: row.title, text: row.archive_text || '', archivedAt: row.archived_at };
}

function color(value: unknown, label: string) {
  const text = String(value || '').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(text)) throw new HttpError(400, `${label}需要是 #RRGGBB`);
  return text.toLowerCase();
}

export function listCustomThemes(db: any) {
  return db.prepare(`SELECT * FROM themes ORDER BY updated_at DESC`).all().map(mapTheme);
}

export function activeThemeId(db: any) {
  return db.prepare(`SELECT theme_id FROM users LIMIT 1`).get()?.theme_id || 'system';
}

function mapTheme(row: any) {
  return {
    id: row.id,
    name: row.name,
    appearance: row.appearance,
    accent: row.accent,
    background: row.background,
    sidebar: row.sidebar,
    text: row.text_color,
    radius: row.radius,
    fontSize: row.font_size,
    updatedAt: row.updated_at,
  };
}

export function createTheme(db: any, input: any, userId: string) {
  const count = db.prepare(`SELECT COUNT(*) AS n FROM themes`).get().n;
  if (Number(count) >= 24) throw new HttpError(400, '自定义皮肤太多了');
  const now = Date.now();
  const id = crypto.randomUUID();
  const theme = normalizeTheme(input);
  db.prepare(`
    INSERT INTO themes (
      id, user_id, name, appearance, accent, background, sidebar, text_color, radius, font_size, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, theme.name, theme.appearance, theme.accent, theme.background, theme.sidebar, theme.text, theme.radius, theme.fontSize, now, now);
  return { id, ...theme, updatedAt: now };
}

export function updateTheme(db: any, id: string, input: any) {
  assertId(id);
  const current = db.prepare(`SELECT * FROM themes WHERE id = ?`).get(id);
  if (!current) throw new HttpError(404, '皮肤不存在');
  const theme = normalizeTheme({ ...mapTheme(current), ...input, name: input.name ?? current.name });
  const now = Date.now();
  db.prepare(`
    UPDATE themes
    SET name = ?, appearance = ?, accent = ?, background = ?, sidebar = ?, text_color = ?, radius = ?, font_size = ?, updated_at = ?
    WHERE id = ?
  `).run(theme.name, theme.appearance, theme.accent, theme.background, theme.sidebar, theme.text, theme.radius, theme.fontSize, now, id);
  return { id, ...theme, updatedAt: now };
}

export function deleteTheme(db: any, id: string) {
  assertId(id);
  const current = db.prepare(`SELECT id FROM themes WHERE id = ?`).get(id);
  if (!current) throw new HttpError(404, '皮肤不存在');
  db.prepare(`DELETE FROM themes WHERE id = ?`).run(id);
  db.prepare(`UPDATE users SET theme_id = 'system' WHERE theme_id = ?`).run(id);
  return { ok: true };
}

export function setActiveTheme(db: any, themeId: string) {
  const id = String(themeId || 'system');
  const builtins = new Set(['system', 'macos-light', 'macos-dark', 'paper', 'graphite', 'pine', 'dusk']);
  if (!builtins.has(id)) {
    assertId(id);
    const theme = db.prepare(`SELECT id FROM themes WHERE id = ?`).get(id);
    if (!theme) throw new HttpError(404, '皮肤不存在');
  }
  db.prepare(`UPDATE users SET theme_id = ?`).run(id);
  return { themeId: id };
}

function normalizeTheme(input: any) {
  const appearance = input.appearance === 'dark' ? 'dark' : 'light';
  const name = String(input.name || '').trim().slice(0, 40);
  if (!name) throw new HttpError(400, '皮肤名称不能为空');
  const radius = cleanPosition(input.radius);
  const fontSize = Number(input.fontSize);
  if (!Number.isFinite(fontSize) || fontSize < 12 || fontSize > 22) throw new HttpError(400, '字号需在 12 到 22 之间');
  return {
    name,
    appearance,
    accent: color(input.accent, '强调色'),
    background: color(input.background, '背景色'),
    sidebar: color(input.sidebar, '侧边栏颜色'),
    text: color(input.text, '文字颜色'),
    radius: Math.min(radius, 28),
    fontSize: Math.round(fontSize),
  };
}

export function exportBackup(db: any) {
  return {
    format: 'markstack-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    library: {
      folders: db.prepare(`SELECT * FROM folders`).all(),
      bookmarks: db.prepare(`SELECT * FROM bookmarks`).all(),
      tags: db.prepare(`SELECT * FROM tags`).all(),
      bookmarkTags: db.prepare(`SELECT * FROM bookmark_tags`).all(),
      lists: db.prepare(`SELECT * FROM lists`).all(),
      listItems: db.prepare(`SELECT * FROM list_items`).all(),
      notebooks: db.prepare(`SELECT * FROM notebooks`).all(),
      notes: db.prepare(`SELECT * FROM notes`).all(),
      noteVersions: db.prepare(`SELECT * FROM note_versions`).all(),
      themes: db.prepare(`SELECT * FROM themes`).all(),
      themeId: activeThemeId(db),
    },
  };
}

export function exportNotesMarkdown(db: any) {
  const notes = db.prepare(`SELECT title, content, updated_at FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC`).all();
  return notes.map((note: any) => `# ${note.title}\n\n${note.content || ''}`).join('\n\n---\n\n');
}

export function exportBookmarksHtml(db: any) {
  const folders = db.prepare(`SELECT * FROM folders WHERE deleted_at IS NULL`).all();
  const bookmarks = db.prepare(`SELECT * FROM bookmarks WHERE deleted_at IS NULL ORDER BY position`).all();
  const byParent = new Map<string, any[]>();
  for (const folder of folders) {
    const key = folder.parent_id || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push({ kind: 'folder', ...folder });
  }
  for (const bookmark of bookmarks) {
    const key = bookmark.folder_id || '';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push({ kind: 'bookmark', ...bookmark });
  }
  const render = (parentId: string): string => (byParent.get(parentId) || [])
    .sort((a, b) => a.position - b.position)
    .map((item) => {
      if (item.kind === 'folder') {
        return `<DT><H3>${escapeHtml(item.name)}</H3>\n<DL><p>\n${render(item.id)}</DL><p>`;
      }
      return `<DT><A HREF="${escapeHtml(item.url)}">${escapeHtml(item.title)}</A>`;
    }).join('\n');
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META CHARSET="UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${render('')}</DL><p>\n`;
}

function escapeHtml(value: string) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function restoreBackup(db: any, payload: any, userId: string) {
  if (!payload || payload.format !== 'markstack-backup' || payload.version !== 1) {
    throw new HttpError(400, '这不是 MarkStack 备份文件');
  }
  const mode = payload.mode === 'replace' ? 'replace' : 'merge';
  if (mode === 'replace' && payload.confirm !== 'REPLACE') {
    throw new HttpError(400, '替换整个库需要确认');
  }
  const library = payload.library || {};
  return transaction(db, () => {
    if (mode === 'replace') {
      for (const table of ['list_items', 'bookmark_tags', 'tags', 'bookmarks', 'folders', 'lists', 'note_versions', 'notes', 'notebooks', 'themes']) {
        db.prepare(`DELETE FROM ${table}`).run();
      }
    }
    insertRows(db, 'folders', library.folders, ['id', 'parent_id', 'name', 'position', 'special', 'created_at', 'updated_at', 'deleted_at']);
    insertRows(db, 'bookmarks', library.bookmarks, [
      'id', 'folder_id', 'title', 'url', 'description', 'note', 'position', 'created_at', 'updated_at', 'deleted_at',
      'pinned', 'read_at', 'link_status', 'link_checked_at', 'link_error', 'archive_text', 'archived_at', 'purged_at', 'browser_sync',
    ]);
    insertRows(db, 'tags', library.tags, ['id', 'name']);
    insertRows(db, 'bookmark_tags', library.bookmarkTags, ['bookmark_id', 'tag_id']);
    insertRows(db, 'lists', library.lists, ['id', 'name', 'position', 'created_at', 'updated_at', 'deleted_at']);
    insertRows(db, 'list_items', library.listItems, ['list_id', 'bookmark_id', 'position']);
    insertRows(db, 'notebooks', library.notebooks, ['id', 'name', 'position', 'created_at', 'updated_at', 'deleted_at']);
    insertRows(db, 'notes', library.notes, ['id', 'notebook_id', 'title', 'content', 'created_at', 'updated_at', 'deleted_at']);
    insertRows(db, 'note_versions', library.noteVersions, ['id', 'note_id', 'title', 'content', 'created_at']);
    for (const theme of library.themes || []) {
      db.prepare(`
        INSERT INTO themes (
          id, user_id, name, appearance, accent, background, sidebar, text_color, radius, font_size, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, appearance = excluded.appearance, accent = excluded.accent,
          background = excluded.background, sidebar = excluded.sidebar, text_color = excluded.text_color,
          radius = excluded.radius, font_size = excluded.font_size, updated_at = excluded.updated_at
      `).run(theme.id, userId, theme.name, theme.appearance, theme.accent, theme.background, theme.sidebar, theme.text_color, theme.radius, theme.font_size, theme.created_at, theme.updated_at);
    }
    if (library.themeId) db.prepare(`UPDATE users SET theme_id = ?`).run(String(library.themeId).slice(0, 80));
    const roots = db.prepare(`SELECT special FROM folders WHERE special IS NOT NULL AND deleted_at IS NULL`).all();
    const have = new Set(roots.map((row: any) => row.special));
    const now = Date.now();
    for (const [special, name, position] of [['toolbar', '书签栏', 0], ['other', '其他书签', 1], ['mobile', '移动书签', 2]] as const) {
      if (!have.has(special)) {
        db.prepare(`
          INSERT INTO folders (id, parent_id, name, position, special, created_at, updated_at, deleted_at)
          VALUES (?, NULL, ?, ?, ?, ?, ?, NULL)
        `).run(crypto.randomUUID(), name, position, special, now, now);
      }
    }
    bump(db);
    return { ok: true, mode };
  });
}

function insertRows(db: any, table: string, rows: any[] | undefined, columns: string[]) {
  if (!Array.isArray(rows)) return;
  const placeholders = columns.map(() => '?').join(', ');
  const sql = `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`;
  const statement = db.prepare(sql);
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    statement.run(...columns.map((column) => {
      if (row[column] !== undefined && row[column] !== null) return row[column];
      if (column === 'pinned') return 0;
      if (column === 'link_status') return 'unknown';
      if (['description', 'note', 'link_error', 'archive_text', 'content', 'title', 'name', 'url'].includes(column)) return '';
      return null;
    }));
  }
}
