import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.ts';

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function sha256(value: any) {
  return createHash('sha256').update(value).digest('hex');
}

export function hashPassword(password: any) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32);
  return `scrypt$16384$${salt.toString('hex')}$${key.toString('hex')}`;
}

export function verifyPassword(password: any, stored: any) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
  const [, nStr, saltHex, keyHex] = parts;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(keyHex, 'hex');
  if (!salt.length || !expected.length) return false;
  const actual = scryptSync(password, salt, expected.length, { N: Number(nStr), r: 8, p: 1 });
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function publicUser(row: any) {
  return {
    id: row.id,
    username: row.username,
    mustChangePassword: Boolean(row.must_change_password),
    themeId: row.theme_id || 'system',
  };
}

export function ensureDefaultUser(db: any, username: string, password?: string | null) {
  const existing = db.prepare('SELECT id FROM users LIMIT 1').get();
  if (existing) return null;
  const supplied = String(password || '');
  const generated = supplied.length < 8;
  const chosen = generated ? randomBytes(18).toString('base64url') : supplied;
  const now = Date.now();
  db.prepare(`
    INSERT INTO users (id, username, password_hash, must_change_password, created_at)
    VALUES (?, ?, ?, 1, ?)
  `).run(crypto.randomUUID(), username, hashPassword(chosen), now);
  return generated ? chosen : null;
}

export function login(db: any, username: any, password: any, kind: string = 'web') {
  const name = String(username || '').trim();
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) return null;
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  const token = randomBytes(32).toString('hex');
  const sessionKind = kind === 'extension' ? 'extension' : 'web';
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, kind, id, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sha256(token), user.id, sessionKind, crypto.randomUUID(), now, now + SESSION_MS);
  return { token, user: publicUser(user) };
}

export function logout(db: any, token: any) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function userFromToken(db: any, token: any) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT users.*
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(sha256(token), Date.now());
  return row ? publicUser(row) : null;
}

export function sessionKindFromToken(db: any, token: any) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT kind FROM sessions WHERE token_hash = ? AND expires_at > ?
  `).get(sha256(token), Date.now());
  return row?.kind === 'extension' ? 'extension' : row ? 'web' : null;
}

export function changePassword(db: any, userId: any, currentPassword: any, newPassword: any, keepToken = '') {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || !verifyPassword(String(currentPassword || ''), user.password_hash)) {
    throw new HttpError(400, '当前密码不正确');
  }
  const next = String(newPassword || '');
  if (next.length < 8 || next.length > 200) throw new HttpError(400, '新密码至少 8 位');
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
    .run(hashPassword(next), userId);
  if (keepToken) {
    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).run(userId, sha256(keepToken));
  }
  return publicUser({ ...user, must_change_password: 0 });
}

export function readBearer(req: any) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function readCookie(req: any, name = 'markstack_session') {
  const header = String(req.headers?.cookie || '');
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}

export function requestToken(req: any) {
  return readBearer(req) || readCookie(req);
}

export function listSessions(db: any, userId: string, currentToken: string) {
  const currentHash = currentToken ? sha256(currentToken) : '';
  return db.prepare(`
    SELECT id, kind, created_at, expires_at, token_hash
    FROM sessions WHERE user_id = ? AND expires_at > ?
    ORDER BY created_at DESC
  `).all(userId, Date.now()).map((row: any) => ({
    id: row.id,
    kind: row.kind || 'web',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    current: row.token_hash === currentHash,
  }));
}

export function revokeSession(db: any, userId: string, sessionId: string) {
  const result = db.prepare(`DELETE FROM sessions WHERE id = ? AND user_id = ?`).run(sessionId, userId);
  if (!result.changes) throw new HttpError(404, '会话不存在');
  return { ok: true };
}

export function revokeExtensionSessions(db: any, userId: string) {
  db.prepare(`DELETE FROM sessions WHERE user_id = ? AND kind = 'extension'`).run(userId);
  return { ok: true };
}
