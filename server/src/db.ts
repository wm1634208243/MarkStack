import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpError } from './errors.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'web',
  id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  special TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS bookmark_tags (
  bookmark_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (bookmark_id, tag_id)
);
CREATE TABLE IF NOT EXISTS lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS list_items (
  list_id TEXT NOT NULL,
  bookmark_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (list_id, bookmark_id)
);
CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  notebook_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_folder ON bookmarks(folder_id);
CREATE INDEX IF NOT EXISTS idx_notes_notebook ON notes(notebook_id);
`;

export function openDatabase(dataDir: any) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'markstack.sqlite'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA busy_timeout = 4000');
  db.exec(SCHEMA);
  seedStructure(db);
  migrate(db);
  return db;
}

function columnNames(db: any, table: string) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row: any) => row.name));
}

function migrate(db: any) {
  const users = columnNames(db, 'users');
  if (!users.has('theme_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN theme_id TEXT NOT NULL DEFAULT 'system'`);
  }
  const bookmarks = columnNames(db, 'bookmarks');
  const addBookmark = (name: string, sql: string) => {
    if (!bookmarks.has(name)) db.exec(sql);
  };
  addBookmark('pinned', `ALTER TABLE bookmarks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`);
  addBookmark('read_at', `ALTER TABLE bookmarks ADD COLUMN read_at INTEGER`);
  addBookmark('link_status', `ALTER TABLE bookmarks ADD COLUMN link_status TEXT NOT NULL DEFAULT 'unknown'`);
  addBookmark('link_checked_at', `ALTER TABLE bookmarks ADD COLUMN link_checked_at INTEGER`);
  addBookmark('link_error', `ALTER TABLE bookmarks ADD COLUMN link_error TEXT NOT NULL DEFAULT ''`);
  addBookmark('archive_text', `ALTER TABLE bookmarks ADD COLUMN archive_text TEXT NOT NULL DEFAULT ''`);
  addBookmark('archived_at', `ALTER TABLE bookmarks ADD COLUMN archived_at INTEGER`);
  addBookmark('purged_at', `ALTER TABLE bookmarks ADD COLUMN purged_at INTEGER`);
  addBookmark('browser_sync', `ALTER TABLE bookmarks ADD COLUMN browser_sync INTEGER NOT NULL DEFAULT 1`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS themes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      appearance TEXT NOT NULL,
      accent TEXT NOT NULL,
      background TEXT NOT NULL,
      sidebar TEXT NOT NULL,
      text_color TEXT NOT NULL,
      radius INTEGER NOT NULL,
      font_size INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS note_versions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_note_versions_note ON note_versions(note_id, created_at)`);
  const sessions = columnNames(db, 'sessions');
  if (!sessions.has('kind')) db.exec(`ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'web'`);
  if (!sessions.has('id')) db.exec(`ALTER TABLE sessions ADD COLUMN id TEXT`);
}

function seedStructure(db: any) {
  const revision = db.prepare(`SELECT value FROM meta WHERE key = 'revision'`).get();
  if (!revision) db.prepare(`INSERT INTO meta (key, value) VALUES ('revision', '0')`).run();
  const roots = db.prepare(`SELECT special FROM folders WHERE special IS NOT NULL AND deleted_at IS NULL`).all();
  const have = new Set(roots.map((row: any) => row.special));
  const now = Date.now();
  const defaults = [
    ['toolbar', '书签栏', 0],
    ['other', '其他书签', 1],
    ['mobile', '移动书签', 2],
  ];
  const insert = db.prepare(`
    INSERT INTO folders (id, parent_id, name, position, special, created_at, updated_at, deleted_at)
    VALUES (?, NULL, ?, ?, ?, ?, ?, NULL)
  `);
  for (const [special, name, position] of defaults) {
    if (!have.has(special)) insert.run(crypto.randomUUID(), name, position, special, now, now);
  }
  const notebook = db.prepare(`SELECT id FROM notebooks WHERE deleted_at IS NULL LIMIT 1`).get();
  if (!notebook) {
    db.prepare(`
      INSERT INTO notebooks (id, name, position, created_at, updated_at, deleted_at)
      VALUES (?, '收件箱', 0, ?, ?, NULL)
    `).run(crypto.randomUUID(), now, now);
  }
}

export function transaction(db: any, fn: any) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw error;
  }
}

export function getRevision(db: any) {
  return Number(db.prepare(`SELECT value FROM meta WHERE key = 'revision'`).get()?.value || 0);
}

export function bump(db: any) {
  const next = getRevision(db) + 1;
  db.prepare(`UPDATE meta SET value = ? WHERE key = 'revision'`).run(String(next));
  return next;
}

export function assertId(id: any) {
  if (typeof id !== 'string' || !/^[0-9a-zA-Z_-]{8,80}$/.test(id)) {
    throw new HttpError(400, '标识无效');
  }
  return id;
}

export function cleanPosition(value: any) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1_000_000, Math.trunc(number)));
}

function cleanLine(value: any, max: any) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

function requireLine(value: any, max: any, label: any) {
  const text = cleanLine(value, max);
  if (!text) throw new HttpError(400, `${label}不能为空`);
  return text;
}

export function cleanUserUrl(value: any) {
  let url = String(value ?? '').trim();
  if (!url) throw new HttpError(400, '链接不能为空');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) url = `https://${url}`;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(400, '链接格式不正确');
  }
  if (parsed.protocol === 'javascript:' || parsed.protocol === 'data:') {
    throw new HttpError(400, '不支持这种链接');
  }
  return url.slice(0, 4000);
}

export function cleanSyncUrl(value: any) {
  const url = String(value ?? '').trim();
  if (!url) throw new HttpError(400, '链接不能为空');
  if (/^javascript:/i.test(url) || /^data:/i.test(url)) throw new HttpError(400, '不支持这种链接');
  return url.slice(0, 4000);
}

function mapFolder(row: any) {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    position: row.position,
    special: row.special,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapBookmark(row: any, tags: any, listIds: any) {
  return {
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    url: row.url,
    description: row.description,
    note: row.note,
    position: row.position,
    tags,
    listIds,
    pinned: Boolean(row.pinned),
    read: row.read_at != null,
    readAt: row.read_at ?? null,
    linkStatus: row.link_status || 'unknown',
    linkCheckedAt: row.link_checked_at ?? null,
    linkError: row.link_error || '',
    hasArchive: Boolean(String(row.archive_text || '').trim()),
    archivedAt: row.archived_at ?? null,
    browserSync: row.browser_sync !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function tagsByBookmark(db: any) {
  const rows = db.prepare(`
    SELECT bookmark_tags.bookmark_id AS bookmarkId, tags.name AS name
    FROM bookmark_tags
    JOIN tags ON tags.id = bookmark_tags.tag_id
    ORDER BY tags.name
  `).all();
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.bookmarkId)) map.set(row.bookmarkId, []);
    map.get(row.bookmarkId).push(row.name);
  }
  return map;
}

function listsByBookmark(db: any) {
  const rows = db.prepare(`
    SELECT list_items.bookmark_id AS bookmarkId, list_items.list_id AS listId
    FROM list_items
    JOIN lists ON lists.id = list_items.list_id AND lists.deleted_at IS NULL
  `).all();
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.bookmarkId)) map.set(row.bookmarkId, []);
    map.get(row.bookmarkId).push(row.listId);
  }
  return map;
}

function aliveFolder(db: any, id: any) {
  const row = db.prepare(`SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!row) throw new HttpError(404, '文件夹不存在');
  return row;
}

export function listFolders(db: any) {
  return db.prepare(`SELECT * FROM folders WHERE deleted_at IS NULL ORDER BY position, name`).all().map(mapFolder);
}

export function listBookmarks(db: any) {
  const tags = tagsByBookmark(db);
  const lists = listsByBookmark(db);
  return db.prepare(`SELECT * FROM bookmarks WHERE deleted_at IS NULL ORDER BY position, title`).all()
    .map((row: any) => mapBookmark(row, tags.get(row.id) || [], lists.get(row.id) || []));
}

export function listTags(db: any) {
  return db.prepare(`
    SELECT tags.id, tags.name, COUNT(bookmark_tags.bookmark_id) AS count
    FROM tags
    JOIN bookmark_tags ON bookmark_tags.tag_id = tags.id
    JOIN bookmarks ON bookmarks.id = bookmark_tags.bookmark_id AND bookmarks.deleted_at IS NULL
    GROUP BY tags.id
    ORDER BY tags.name
  `).all().map((row: any) => ({ id: row.id, name: row.name, count: row.count }));
}

export function listLists(db: any) {
  const lists = db.prepare(`SELECT * FROM lists WHERE deleted_at IS NULL ORDER BY position, name`).all();
  const items = db.prepare(`
    SELECT list_items.list_id AS listId, list_items.bookmark_id AS bookmarkId, list_items.position AS position
    FROM list_items
    JOIN bookmarks ON bookmarks.id = list_items.bookmark_id AND bookmarks.deleted_at IS NULL
    ORDER BY list_items.position
  `).all();
  return lists.map((list: any) => ({
    id: list.id,
    name: list.name,
    position: list.position,
    bookmarkIds: items.filter((item: any) => item.listId === list.id).map((item: any) => item.bookmarkId),
    updatedAt: list.updated_at,
  }));
}

export function listNotebooks(db: any) {
  return db.prepare(`SELECT * FROM notebooks WHERE deleted_at IS NULL ORDER BY position, name`).all()
    .map((row: any) => ({
      id: row.id,
      name: row.name,
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
}

export function listNotes(db: any) {
  return db.prepare(`SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC`).all()
    .map((row: any) => ({
      id: row.id,
      notebookId: row.notebook_id,
      title: row.title,
      content: row.content,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
}

function nextPosition(db: any, parentId: any) {
  const row = db.prepare(`
    SELECT COALESCE(MAX(position), -1) AS maxPos FROM (
      SELECT position FROM folders WHERE parent_id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT position FROM bookmarks WHERE folder_id = ? AND deleted_at IS NULL
    )
  `).get(parentId, parentId);
  return Number(row?.maxPos ?? -1) + 1;
}

function assertNoCycle(db: any, id: any, parentId: any) {
  let current = parentId;
  const seen = new Set();
  while (current) {
    if (current === id || seen.has(current)) throw new HttpError(400, '不能把文件夹移到自己里面');
    seen.add(current);
    const row = db.prepare(`SELECT parent_id FROM folders WHERE id = ?`).get(current);
    if (!row || row.parent_id == null) break;
    current = row.parent_id;
  }
}

function replaceTags(db: any, bookmarkId: any, tags: any) {
  db.prepare(`DELETE FROM bookmark_tags WHERE bookmark_id = ?`).run(bookmarkId);
  const names: any[] = [];
  for (const tag of tags || []) {
    const name = cleanLine(tag, 40);
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 20) break;
  }
  for (const name of names) {
    let tag = db.prepare(`SELECT id FROM tags WHERE name = ?`).get(name);
    if (!tag) {
      const id = crypto.randomUUID();
      db.prepare(`INSERT INTO tags (id, name) VALUES (?, ?)`).run(id, name);
      tag = { id };
    }
    db.prepare(`INSERT OR IGNORE INTO bookmark_tags (bookmark_id, tag_id) VALUES (?, ?)`).run(bookmarkId, tag.id);
  }
  db.prepare(`DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM bookmark_tags)`).run();
}

export function createFolder(db: any, input: any) {
  return transaction(db, () => {
    const parent = aliveFolder(db, assertId(input.parentId));
    const name = requireLine(input.name, 200, '文件夹名称');
    const now = Date.now();
    const id = crypto.randomUUID();
    const position = nextPosition(db, parent.id);
    db.prepare(`
      INSERT INTO folders (id, parent_id, name, position, special, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)
    `).run(id, parent.id, name, position, now, now);
    bump(db);
    return mapFolder(db.prepare(`SELECT * FROM folders WHERE id = ?`).get(id));
  });
}

export function updateFolder(db: any, id: any, input: any) {
  return transaction(db, () => {
    const folder = aliveFolder(db, assertId(id));
    if (folder.special && (input.parentId || input.position != null)) {
      throw new HttpError(400, '浏览器根目录不能移动');
    }
    const name = input.name == null ? folder.name : requireLine(input.name, 200, '文件夹名称');
    let parentId = folder.parent_id;
    if (!folder.special && input.parentId) {
      const parent = aliveFolder(db, assertId(input.parentId));
      assertNoCycle(db, folder.id, parent.id);
      parentId = parent.id;
    }
    const position = input.position == null || folder.special ? folder.position : cleanPosition(input.position);
    const now = Date.now();
    db.prepare(`UPDATE folders SET name = ?, parent_id = ?, position = ?, updated_at = ? WHERE id = ?`)
      .run(name, parentId, position, now, folder.id);
    bump(db);
    return mapFolder(db.prepare(`SELECT * FROM folders WHERE id = ?`).get(folder.id));
  });
}

export function deleteFolderTree(db: any, id: any, options: { missingOk?: boolean } = {}) {
  const missingOk = options.missingOk === true;
  const folder = db.prepare(`SELECT * FROM folders WHERE id = ?`).get(assertId(id));
  if (!folder) {
    if (missingOk) return false;
    throw new HttpError(404, '文件夹不存在');
  }
  if (folder.special) throw new HttpError(400, '不能删除浏览器根目录');
  if (folder.deleted_at) return false;
  const now = Date.now();
  const ids: any[] = [];
  const stack = [folder.id];
  while (stack.length) {
    const current = stack.pop();
    ids.push(current);
    const children = db.prepare(`SELECT id FROM folders WHERE parent_id = ? AND deleted_at IS NULL`).all(current);
    for (const child of children) stack.push(child.id);
  }
  for (const folderId of ids) {
    db.prepare(`UPDATE bookmarks SET deleted_at = ?, updated_at = ? WHERE folder_id = ? AND deleted_at IS NULL`)
      .run(now, now, folderId);
    db.prepare(`UPDATE folders SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
      .run(now, now, folderId);
  }
  return true;
}

export function removeFolder(db: any, id: any) {
  return transaction(db, () => {
    deleteFolderTree(db, id);
    bump(db);
    return { ok: true };
  });
}

export function createBookmark(db: any, input: any) {
  return transaction(db, () => {
    const folder = aliveFolder(db, assertId(input.folderId));
    const title = requireLine(input.title, 500, '标题');
    const url = cleanUserUrl(input.url);
    const description = cleanLine(input.description, 4000);
    const note = cleanLine(input.note, 100000);
    const now = Date.now();
    const id = crypto.randomUUID();
    const position = input.position == null ? nextPosition(db, folder.id) : cleanPosition(input.position);
    const browserSync = input.browserSync === false ? 0 : 1;
    db.prepare(`
      INSERT INTO bookmarks (
        id, folder_id, title, url, description, note, position, browser_sync, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(id, folder.id, title, url, description, note, position, browserSync, now, now);
    replaceTags(db, id, Array.isArray(input.tags) ? input.tags : []);
    bump(db);
    return listBookmarks(db).find((bookmark: any) => bookmark.id === id);
  });
}

export function updateBookmark(db: any, id: any, input: any) {
  return transaction(db, () => {
    assertId(id);
    const current = db.prepare(`SELECT * FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!current) throw new HttpError(404, '书签不存在');
    const folder = input.folderId ? aliveFolder(db, assertId(input.folderId)) : { id: current.folder_id };
    const title = input.title == null ? current.title : requireLine(input.title, 500, '标题');
    const url = input.url == null ? current.url : cleanUserUrl(input.url);
    const description = input.description == null ? current.description : cleanLine(input.description, 4000);
    const note = input.note == null ? current.note : cleanLine(input.note, 100000);
    const position = input.position == null ? current.position : cleanPosition(input.position);
    const now = Date.now();
    db.prepare(`
      UPDATE bookmarks
      SET folder_id = ?, title = ?, url = ?, description = ?, note = ?, position = ?, updated_at = ?
      WHERE id = ?
    `).run(folder.id, title, url, description, note, position, now, id);
    if (Array.isArray(input.tags)) replaceTags(db, id, input.tags);
    if (input.pinned != null) {
      db.prepare(`UPDATE bookmarks SET pinned = ? WHERE id = ?`).run(input.pinned ? 1 : 0, id);
    }
    if (input.read === true) {
      db.prepare(`UPDATE bookmarks SET read_at = ? WHERE id = ?`).run(Date.now(), id);
    } else     if (input.read === false) {
      db.prepare(`UPDATE bookmarks SET read_at = NULL WHERE id = ?`).run(id);
    }
    if (input.browserSync != null) {
      db.prepare(`UPDATE bookmarks SET browser_sync = ? WHERE id = ?`).run(input.browserSync ? 1 : 0, id);
    }
    bump(db);
    return listBookmarks(db).find((bookmark: any) => bookmark.id === id);
  });
}

export function removeBookmark(db: any, id: any) {
  return transaction(db, () => {
    assertId(id);
    const current = db.prepare(`SELECT id FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!current) throw new HttpError(404, '书签不存在');
    const now = Date.now();
    db.prepare(`UPDATE bookmarks SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
    bump(db);
    return { ok: true };
  });
}

export function createList(db: any, input: any) {
  return transaction(db, () => {
    const name = requireLine(input.name, 80, '清单名称');
    const now = Date.now();
    const position = Number(db.prepare(`SELECT COALESCE(MAX(position), -1) AS m FROM lists WHERE deleted_at IS NULL`).get().m) + 1;
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO lists (id, name, position, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, NULL)
    `).run(id, name, position, now, now);
    return { id, name, position, bookmarkIds: [], updatedAt: now };
  });
}

export function updateList(db: any, id: any, input: any) {
  assertId(id);
  const current = db.prepare(`SELECT * FROM lists WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) throw new HttpError(404, '清单不存在');
  const name = input.name == null ? current.name : requireLine(input.name, 80, '清单名称');
  const now = Date.now();
  db.prepare(`UPDATE lists SET name = ?, updated_at = ? WHERE id = ?`).run(name, now, id);
  return { id, name, position: current.position, updatedAt: now };
}

export function removeList(db: any, id: any) {
  assertId(id);
  const current = db.prepare(`SELECT id FROM lists WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) throw new HttpError(404, '清单不存在');
  const now = Date.now();
  db.prepare(`UPDATE lists SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
  db.prepare(`DELETE FROM list_items WHERE list_id = ?`).run(id);
  return { ok: true };
}

export function addListItem(db: any, listId: any, bookmarkId: any) {
  assertId(listId);
  assertId(bookmarkId);
  const list = db.prepare(`SELECT id FROM lists WHERE id = ? AND deleted_at IS NULL`).get(listId);
  if (!list) throw new HttpError(404, '清单不存在');
  const bookmark = db.prepare(`SELECT id FROM bookmarks WHERE id = ? AND deleted_at IS NULL`).get(bookmarkId);
  if (!bookmark) throw new HttpError(404, '书签不存在');
  const position = Number(db.prepare(`SELECT COALESCE(MAX(position), -1) AS m FROM list_items WHERE list_id = ?`).get(listId).m) + 1;
  db.prepare(`INSERT OR IGNORE INTO list_items (list_id, bookmark_id, position) VALUES (?, ?, ?)`).run(listId, bookmarkId, position);
  return { ok: true };
}

export function removeListItem(db: any, listId: any, bookmarkId: any) {
  assertId(listId);
  assertId(bookmarkId);
  db.prepare(`DELETE FROM list_items WHERE list_id = ? AND bookmark_id = ?`).run(listId, bookmarkId);
  return { ok: true };
}

export function createNotebook(db: any, input: any) {
  const name = requireLine(input.name, 80, '笔记本名称');
  const now = Date.now();
  const position = Number(db.prepare(`SELECT COALESCE(MAX(position), -1) AS m FROM notebooks WHERE deleted_at IS NULL`).get().m) + 1;
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO notebooks (id, name, position, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, NULL)
  `).run(id, name, position, now, now);
  return { id, name, position, createdAt: now, updatedAt: now };
}

export function updateNotebook(db: any, id: any, input: any) {
  assertId(id);
  const current = db.prepare(`SELECT * FROM notebooks WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) throw new HttpError(404, '笔记本不存在');
  const name = requireLine(input.name, 80, '笔记本名称');
  const now = Date.now();
  db.prepare(`UPDATE notebooks SET name = ?, updated_at = ? WHERE id = ?`).run(name, now, id);
  return { id, name, position: current.position, createdAt: current.created_at, updatedAt: now };
}

export function removeNotebook(db: any, id: any) {
  return transaction(db, () => {
    assertId(id);
    const current = db.prepare(`SELECT * FROM notebooks WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!current) throw new HttpError(404, '笔记本不存在');
    const now = Date.now();
    db.prepare(`UPDATE notes SET notebook_id = NULL, updated_at = ? WHERE notebook_id = ? AND deleted_at IS NULL`).run(now, id);
    db.prepare(`UPDATE notebooks SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
    return { ok: true };
  });
}

export function createNote(db: any, input: any) {
  const title = requireLine(input.title, 200, '标题');
  const content = cleanLine(input.content, 200000);
  let notebookId = null;
  if (input.notebookId) {
    assertId(input.notebookId);
    const notebook = db.prepare(`SELECT id FROM notebooks WHERE id = ? AND deleted_at IS NULL`).get(input.notebookId);
    if (!notebook) throw new HttpError(404, '笔记本不存在');
    notebookId = notebook.id;
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO notes (id, notebook_id, title, content, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)
  `).run(id, notebookId, title, content, now, now);
  saveNoteVersion(db, id, title, content, now);
  bump(db);
  return { id, notebookId, title, content, createdAt: now, updatedAt: now };
}

export function updateNote(db: any, id: any, input: any) {
  assertId(id);
  const current = db.prepare(`SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) throw new HttpError(404, '笔记不存在');
  const title = input.title == null ? current.title : requireLine(input.title, 200, '标题');
  const content = input.content == null ? current.content : cleanLine(input.content, 200000);
  let notebookId = current.notebook_id;
  if (input.notebookId !== undefined) {
    if (!input.notebookId) notebookId = null;
    else {
      assertId(input.notebookId);
      const notebook = db.prepare(`SELECT id FROM notebooks WHERE id = ? AND deleted_at IS NULL`).get(input.notebookId);
      if (!notebook) throw new HttpError(404, '笔记本不存在');
      notebookId = notebook.id;
    }
  }
  const now = Date.now();
  db.prepare(`UPDATE notes SET notebook_id = ?, title = ?, content = ?, updated_at = ? WHERE id = ?`)
    .run(notebookId, title, content, now, id);
  saveNoteVersion(db, id, title, content, now);
  bump(db);
  return { id, notebookId, title, content, createdAt: current.created_at, updatedAt: now };
}

function saveNoteVersion(db: any, noteId: string, title: string, content: string, now: number) {
  const latest = db.prepare(`
    SELECT title, content FROM note_versions WHERE note_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(noteId);
  if (latest && latest.title === title && latest.content === content) return;
  db.prepare(`
    INSERT INTO note_versions (id, note_id, title, content, created_at) VALUES (?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), noteId, title, content, now);
  const stale = db.prepare(`
    SELECT id FROM note_versions WHERE note_id = ? ORDER BY created_at DESC
  `).all(noteId).slice(50);
  for (const row of stale) db.prepare(`DELETE FROM note_versions WHERE id = ?`).run(row.id);
}

export function removeNote(db: any, id: any) {
  assertId(id);
  const current = db.prepare(`SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL`).get(id);
  if (!current) throw new HttpError(404, '笔记不存在');
  const now = Date.now();
  db.prepare(`UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
  bump(db);
  return { ok: true };
}

export function buildSearchDocs(db: any) {
  const folderName = new Map(listFolders(db).map((folder: any) => [folder.id, folder.name]));
  const notebookName = new Map(listNotebooks(db).map((notebook: any) => [notebook.id, notebook.name]));
  const tags = tagsByBookmark(db);
  const docs: any[] = [];
  for (const bookmark of db.prepare(`SELECT * FROM bookmarks WHERE deleted_at IS NULL`).all()) {
    docs.push({
      kind: 'bookmark',
      id: bookmark.id,
      title: bookmark.title,
      url: bookmark.url,
      description: bookmark.description,
      note: bookmark.note,
      content: bookmark.archive_text || '',
      tags: tags.get(bookmark.id) || [],
      folderName: folderName.get(bookmark.folder_id) || '',
      notebookName: '',
    });
  }
  for (const note of db.prepare(`SELECT * FROM notes WHERE deleted_at IS NULL`).all()) {
    docs.push({
      kind: 'note',
      id: note.id,
      title: note.title,
      url: '',
      description: '',
      note: '',
      content: note.content,
      tags: [],
      folderName: '',
      notebookName: note.notebook_id ? (notebookName.get(note.notebook_id) || '') : '未分类',
    });
  }
  return docs;
}

export function applyImport(db: any, root: any) {
  return transaction(db, () => {
    const specials = Object.fromEntries(
      db.prepare(`SELECT * FROM folders WHERE special IS NOT NULL AND deleted_at IS NULL`).all()
        .map((row: any) => [row.special, row]),
    );
    const counts = { foldersCreated: 0, bookmarksCreated: 0, bookmarksUpdated: 0 };
    const counters = new Map();

    function alloc(folderId: any) {
      if (!counters.has(folderId)) counters.set(folderId, nextPosition(db, folderId));
      const value = counters.get(folderId);
      counters.set(folderId, value + 1);
      return value;
    }

    function ensureFolder(parentId: any, name: any) {
      const existing = db.prepare(`
        SELECT id FROM folders WHERE parent_id = ? AND name = ? AND deleted_at IS NULL
      `).get(parentId, name);
      if (existing) return existing.id;
      const now = Date.now();
      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO folders (id, parent_id, name, position, special, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)
      `).run(id, parentId, name, alloc(parentId), now, now);
      counts.foldersCreated += 1;
      return id;
    }

    function ensureBookmark(folderId: any, node: any) {
      const existing = db.prepare(`
        SELECT * FROM bookmarks WHERE folder_id = ? AND url = ? AND deleted_at IS NULL
      `).get(folderId, node.url);
      const now = Date.now();
      if (existing) {
        const description = node.description || existing.description;
        if (existing.title !== node.title || existing.description !== description) {
          db.prepare(`UPDATE bookmarks SET title = ?, description = ?, updated_at = ? WHERE id = ?`)
            .run(node.title, description, now, existing.id);
        }
        if (node.tags?.length) replaceTags(db, existing.id, node.tags);
        counts.bookmarksUpdated += 1;
        return;
      }
      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO bookmarks (
          id, folder_id, title, url, description, note, position, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, NULL)
      `).run(id, folderId, node.title, node.url, node.description || '', alloc(folderId), now, now);
      if (node.tags?.length) replaceTags(db, id, node.tags);
      counts.bookmarksCreated += 1;
    }

    function walk(nodes: any, parentId: any) {
      for (const node of nodes || []) {
        if (node.type === 'folder') {
          if (node.special && specials[node.special]) {
            walk(node.children, specials[node.special].id);
            continue;
          }
          const folderParent = parentId || specials.other.id;
          const folderId = ensureFolder(folderParent, node.name);
          walk(node.children, folderId);
          continue;
        }
        ensureBookmark(parentId || specials.toolbar.id, node);
      }
    }

    walk(root.children, null);
    bump(db);
    return counts;
  });
}

export function syncSnapshot(db: any) {
  const folders = db.prepare(`SELECT * FROM folders ORDER BY position, name`).all().map(mapFolder);
  const bookmarks = db.prepare(`SELECT * FROM bookmarks ORDER BY position, title`).all().map((row: any) => ({
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    url: row.url,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    browserSync: row.browser_sync !== 0,
  }));
  return { revision: getRevision(db), serverTime: Date.now(), folders, bookmarks };
}

function upsertSyncedFolder(db: any, input: any, now: any) {
  const id = assertId(input.id);
  const name = requireLine(input.name, 200, '文件夹名称');
  const parentId = assertId(input.parentId);
  const parent = db.prepare(`SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL`).get(parentId);
  if (!parent) throw new HttpError(400, '上级文件夹不存在');
  const position = cleanPosition(input.position);
  const existing = db.prepare(`SELECT * FROM folders WHERE id = ?`).get(id);
  if (existing?.special) return mapFolder(existing);
  if (existing) {
    assertNoCycle(db, id, parentId);
    db.prepare(`
      UPDATE folders
      SET parent_id = ?, name = ?, position = ?, updated_at = ?, deleted_at = NULL
      WHERE id = ?
    `).run(parentId, name, position, now, id);
  } else {
    db.prepare(`
      INSERT INTO folders (id, parent_id, name, position, special, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, NULL, ?, ?, NULL)
    `).run(id, parentId, name, position, now, now);
  }
  return mapFolder(db.prepare(`SELECT * FROM folders WHERE id = ?`).get(id));
}

function upsertSyncedBookmark(db: any, input: any, now: any) {
  const id = assertId(input.id);
  const folderId = assertId(input.folderId);
  const folder = db.prepare(`SELECT id FROM folders WHERE id = ? AND deleted_at IS NULL`).get(folderId);
  if (!folder) throw new HttpError(400, '书签所在文件夹不存在');
  const title = requireLine(input.title, 500, '标题');
  const url = cleanSyncUrl(input.url);
  const position = cleanPosition(input.position);
  const existing = db.prepare(`SELECT * FROM bookmarks WHERE id = ?`).get(id);
  if (existing) {
    db.prepare(`
      UPDATE bookmarks
      SET folder_id = ?, title = ?, url = ?, position = ?, updated_at = ?, deleted_at = NULL
      WHERE id = ?
    `).run(folderId, title, url, position, now, id);
  } else {
    db.prepare(`
      INSERT INTO bookmarks (
        id, folder_id, title, url, description, note, position, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, '', '', ?, ?, ?, NULL)
    `).run(id, folderId, title, url, position, now, now);
  }
  const row = db.prepare(`SELECT * FROM bookmarks WHERE id = ?`).get(id);
  return {
    id: row.id,
    folderId: row.folder_id,
    title: row.title,
    url: row.url,
    position: row.position,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

export function applySyncPush(db: any, body: any) {
  const folders = Array.isArray(body?.folders) ? body.folders : [];
  const bookmarks = Array.isArray(body?.bookmarks) ? body.bookmarks : [];
  const deleteFolderIds = Array.isArray(body?.deleteFolderIds) ? body.deleteFolderIds : [];
  const deleteBookmarkIds = Array.isArray(body?.deleteBookmarkIds) ? body.deleteBookmarkIds : [];
  const total = folders.length + bookmarks.length + deleteFolderIds.length + deleteBookmarkIds.length;
  if (total > 8000) throw new HttpError(400, '一次同步的变更太多');

  return transaction(db, () => {
    const now = Date.now();
    const savedFolders: any[] = [];
    let pending = [...folders];
    for (let guard = 0; pending.length && guard < 64; guard += 1) {
      const next: any[] = [];
      for (const folder of pending) {
        const parentAlive = folder.parentId
          && db.prepare(`SELECT id FROM folders WHERE id = ? AND deleted_at IS NULL`).get(folder.parentId);
        const parentInBatch = pending.some((item: any) => item !== folder && item.id === folder.parentId);
        if (!parentAlive && parentInBatch) {
          next.push(folder);
          continue;
        }
        savedFolders.push(upsertSyncedFolder(db, folder, now));
      }
      if (next.length === pending.length) throw new HttpError(400, '文件夹层级无法解析');
      pending = next;
    }
    if (pending.length) throw new HttpError(400, '文件夹层级无法解析');

    const savedBookmarks = bookmarks.map((bookmark: any) => upsertSyncedBookmark(db, bookmark, now));
    const removedBookmarks: any[] = [];
    for (const id of deleteBookmarkIds) {
      if (typeof id !== 'string') continue;
      const current = db.prepare(`SELECT * FROM bookmarks WHERE id = ?`).get(id);
      if (!current || current.deleted_at) continue;
      db.prepare(`UPDATE bookmarks SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id);
      removedBookmarks.push({ id, deletedAt: now, updatedAt: now });
    }
    const removedFolders: any[] = [];
    for (const id of deleteFolderIds) {
      if (typeof id !== 'string') continue;
      try {
        const changed = deleteFolderTree(db, id, { missingOk: true });
        if (changed) removedFolders.push({ id, deletedAt: now, updatedAt: now });
      } catch (error) {
        if (error instanceof HttpError && error.status === 400) continue;
        throw error;
      }
    }
    const revision = bump(db);
    return { revision, folders: savedFolders, bookmarks: savedBookmarks, removedFolders, removedBookmarks };
  });
}
