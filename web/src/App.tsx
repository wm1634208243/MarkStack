import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Library } from './Library';
import { Notes } from './Notes';
import { SearchDialog } from './SearchDialog';
import { Settings } from './Settings';
import { Tools } from './Tools';
import { Trash } from './Trash';
import { ExtensionPrompt } from './ExtensionPrompt';
import { applyTheme, nextThemeId, resolveTheme, type ThemeTokens } from './theme';

type View = 'bookmarks' | 'later' | 'notes' | 'trash' | 'tools' | 'settings';
type User = { id: string; username: string; mustChangePassword: boolean; themeId: string };

function Mark() {
  return (
    <div className="mark" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [view, setView] = useState<View>('bookmarks');
  const [data, setData] = useState<any>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [error, setError] = useState('');
  const [noteId, setNoteId] = useState('');
  const [customThemes, setCustomThemes] = useState<ThemeTokens[]>([]);
  const [themeId, setThemeId] = useState('system');
  const [systemDark, setSystemDark] = useState(window.matchMedia('(prefers-color-scheme: dark)').matches);

  const load = useCallback(async () => {
    const [folders, bookmarks, tags, lists, notebooks, notes] = await Promise.all([
      api('/api/folders'),
      api('/api/bookmarks'),
      api('/api/tags'),
      api('/api/lists'),
      api('/api/notebooks'),
      api('/api/notes'),
    ]);
    setData({ folders, bookmarks, tags, lists, notebooks, notes });
  }, []);

  const loadTheme = useCallback(async () => {
    const payload = await api<{ themeId: string; themes: ThemeTokens[] }>('/api/themes');
    setThemeId(payload.themeId || 'system');
    setCustomThemes((payload.themes || []).map((theme) => ({ ...theme, custom: true })));
  }, []);

  useEffect(() => {
    api<User>('/api/auth/me')
      .then(async (me) => {
        setUser(me);
        if (!me.mustChangePassword) {
          await load();
          await loadTheme();
        }
      })
      .catch(() => setUser(null))
      .finally(() => setBooting(false));
  }, [load, loadTheme]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    applyTheme(resolveTheme(themeId, customThemes, systemDark));
  }, [themeId, customThemes, systemDark]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (meta && !event.shiftKey && key === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (meta && event.shiftKey && key === 'n') {
        event.preventDefault();
        setView('notes');
        window.dispatchEvent(new Event('markstack:new-note'));
      }
      if (meta && event.shiftKey && key === 'b') {
        event.preventDefault();
        setView('bookmarks');
        window.dispatchEvent(new Event('markstack:new-bookmark'));
      }
      if (meta && event.shiftKey && key === 'y') {
        event.preventDefault();
        const next = nextThemeId(themeId, customThemes);
        setThemeId(next);
        api('/api/themes/active', { method: 'PUT', body: { themeId: next } }).catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [themeId, customThemes]);

  async function refresh() {
    try {
      await load();
      setError('');
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* already gone */ }
    setUser(null);
    setData(null);
  }

  if (booting) return <div className="login-wrap"><p>正在打开 MarkStack…</p></div>;
  if (!user) return <Login onSuccess={async (next) => {
    setUser(next);
    if (!next.mustChangePassword) {
      await load();
      await loadTheme();
    }
  }} />;
  if (user.mustChangePassword) {
    return <ForcePassword user={user} onUser={async (next) => {
      setUser(next);
      if (!next.mustChangePassword) {
        await load();
        await loadTheme();
      }
    }} onLogout={logout} />;
  }

  const nav: Array<[View, string, string]> = [
    ['bookmarks', '书签', 'nav-bookmarks'],
    ['later', '稍后读', 'nav-later'],
    ['notes', '笔记', 'nav-notes'],
    ['trash', '回收站', 'nav-trash'],
    ['tools', '整理', 'nav-tools'],
    ['settings', '设置', 'nav-settings'],
  ];

  return (
    <div className="app-bg">
      <div className="shell">
        <header className="topbar">
          <div className="brand">
            <Mark />
            <h1>MarkStack</h1>
          </div>
          <div className="search-launch">
            <input readOnly placeholder="搜索书签和笔记" aria-label="搜索书签和笔记，快捷键 Ctrl+K 或 Cmd+K" data-testid="search-open" onFocus={() => setSearchOpen(true)} onClick={() => setSearchOpen(true)} />
            <span className="kbd" title="Ctrl+K 或 Cmd+K">Ctrl+K / ⌘K</span>
          </div>
          <div className="who">{user.username}</div>
        </header>
        <div className="body">
          <aside className="side">
            <p className="side-label">资料库</p>
            {nav.map(([id, label, testId]) => (
              <button key={id} className={`nav-btn ${view === id ? 'active' : ''}`} data-testid={testId} onClick={() => setView(id)}>
                <NavIcon name={id} />
                {label}
              </button>
            ))}
            <p className="hint side-foot">Ctrl+K / ⌘K 搜索。Ctrl+Shift+N 新建笔记，Ctrl+Shift+B 新建书签，Ctrl+Shift+Y 换肤。</p>
          </aside>
          <main className="main">
            <ExtensionPrompt />
            {error && <p className="error">{error}</p>}
            {data && view === 'bookmarks' && <Library data={data} mode="all" onChanged={refresh} onError={setError} />}
            {data && view === 'later' && <Library data={data} mode="unread" onChanged={refresh} onError={setError} />}
            {data && view === 'notes' && <Notes data={data} selectedId={noteId} onSelect={setNoteId} onChanged={refresh} onError={setError} />}
            {view === 'trash' && <Trash onChanged={refresh} />}
            {view === 'tools' && <Tools />}
            {view === 'settings' && (
              <Settings
                user={user}
                themeId={themeId}
                customThemes={customThemes}
                onUser={setUser}
                onTheme={async (id) => {
                  setThemeId(id);
                  await api('/api/themes/active', { method: 'PUT', body: { themeId: id } });
                }}
                onThemes={loadTheme}
                onLogout={logout}
              />
            )}
          </main>
        </div>
        <nav className="tabbar">
          {nav.map(([id, label, testId]) => (
            <button key={id} className={view === id ? 'active' : ''} data-testid={`tab-${testId}`} onClick={() => setView(id)}>{label}</button>
          ))}
        </nav>
      </div>
      {searchOpen && (
        <SearchDialog
          onClose={() => setSearchOpen(false)}
          onOpenBookmark={() => { setSearchOpen(false); setView('bookmarks'); }}
          onOpenNote={(id) => { setSearchOpen(false); setNoteId(id); setView('notes'); }}
        />
      )}
    </div>
  );
}

function NavIcon({ name }: { name: View }) {
  const paths: Record<View, string> = {
    bookmarks: 'M5 4.5h8.5A1.5 1.5 0 0 1 15 6v11.2l-5-2.4-5 2.4V6A1.5 1.5 0 0 1 6.5 4.5H5z',
    later: 'M10 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12zm0 2.2V10l2.6 1.6',
    notes: 'M5 4.5h7l3.5 3.5V16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1zm7 0V8h3.2',
    trash: 'M6 7h8M8 7V5.8h4V7M7.2 7l.6 8.2h4.4l.6-8.2',
    tools: 'M8 12.5 4.8 15.2a1 1 0 0 1-1.4-1.4L6.6 11A4.2 4.2 0 1 1 11 14.8l2.6 2.6a1 1 0 0 1-1.4 1.4L9.6 16.2',
    settings: 'M10 7.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6zM10 3.5v1.6M10 14.9v1.6M4.2 6.2l1.3 1M14.5 13.8l1.3 1M3.5 10h1.6M14.9 10h1.6M4.2 13.8l1.3-1M14.5 6.2l1.3-1',
  };
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Login({ onSuccess }: { onSuccess: (user: User) => Promise<void> }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ user: User }>('/api/auth/login', { method: 'POST', body: { username, password } });
      await onSuccess(result.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-bg">
      <div className="login-wrap">
        <form className="login-card stack" onSubmit={submit}>
          <div className="brand"><Mark /><div><h1>MarkStack</h1><p>自托管的书签与笔记</p></div></div>
          <label><span>用户名</span><input data-testid="login-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" /></label>
          <label><span>密码</span><input data-testid="login-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" /></label>
          {error && <p className="error">{error}</p>}
          <button className="primary" type="submit" disabled={busy}>{busy ? '正在登录…' : '登录'}</button>
          <p className="hint">单用户服务。第一次启动的密码写在服务器日志，以及数据目录里的 initial-password.txt（权限 600）。默认安装时，这个目录是 Compose 文件或安装命令所在目录下的 ./markstack-data。登录后必须修改。网页会话放在 HttpOnly Cookie 里，不会写进 localStorage。</p>
        </form>
      </div>
    </div>
  );
}

function ForcePassword({ user, onUser, onLogout }: { user: User; onUser: (user: User) => Promise<void>; onLogout: () => Promise<void> }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      const next = await api<User>('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
      await onUser(next);
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <div className="app-bg">
      <div className="login-wrap">
        <form className="login-card stack" onSubmit={submit}>
          <h1>请先修改初始密码</h1>
          <p className="hint">账号 {user.username} 仍在使用启动时生成的密码。改完之前不能打开书签和笔记。</p>
          <label><span>当前密码</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} data-testid="force-current" /></label>
          <label><span>新密码（至少 8 位）</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} data-testid="force-next" /></label>
          {error && <p className="error">{error}</p>}
          <button className="primary" type="submit">修改并进入</button>
          <button className="ghost" type="button" onClick={onLogout}>退出</button>
        </form>
      </div>
    </div>
  );
}
