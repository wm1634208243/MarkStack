import { useEffect, useState } from 'react';
import { api } from './api';
import { BUILTIN_THEMES, resolveTheme, type ThemeTokens } from './theme';

type User = { username: string; mustChangePassword: boolean };
type Session = { id: string; kind: string; createdAt: number; expiresAt: number; current: boolean };

const EMPTY: ThemeTokens = {
  id: '',
  name: '我的皮肤',
  appearance: 'light',
  accent: '#007aff',
  background: '#c5d0de',
  sidebar: '#f3f6fb',
  text: '#1d1d1f',
  radius: 12,
  fontSize: 14,
  custom: true,
};

export function Settings({
  user, themeId, customThemes, onUser, onTheme, onThemes, onLogout,
}: {
  user: User;
  themeId: string;
  customThemes: ThemeTokens[];
  onUser: (user: any) => void;
  onTheme: (id: string) => Promise<void>;
  onThemes: () => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<ThemeTokens>(EMPTY);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [upgrade, setUpgrade] = useState<any>(null);
  const [upgradeMessage, setUpgradeMessage] = useState('');
  const [upgradeError, setUpgradeError] = useState('');
  const [upgrading, setUpgrading] = useState(false);

  useEffect(() => {
    api<Session[]>('/api/auth/sessions').then(setSessions).catch(() => undefined);
  }, [message]);

  useEffect(() => {
    api('/api/system/upgrade').then(setUpgrade).catch((err: any) => setUpgradeError(err.message));
  }, []);

  const preview = resolveTheme(draft.id || 'custom-preview', [draft], false);

  async function saveTheme() {
    setError('');
    const saved = await api<ThemeTokens>('/api/themes', { method: 'POST', body: draft });
    await onThemes();
    await onTheme(saved.id);
    setMessage('已保存皮肤');
  }

  return (
    <div className="settings" data-testid="settings-view">
      <h2>设置</h2>
      <p className="muted">登录账号：{user.username}。这是单用户服务，没有注册，也没有多用户隔离。</p>
      <form className="stack sheet" onSubmit={async (event) => {
        event.preventDefault();
        setError('');
        try {
          onUser(await api('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } }));
          setCurrentPassword('');
          setNewPassword('');
          setMessage('密码已更新，其他登录会被退出');
        } catch (err: any) {
          setError(err.message);
        }
      }}>
        <label><span>当前密码</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>
        <label><span>新密码（至少 8 位）</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
        {error && <p className="error">{error}</p>}
        {message && <p className="hint">{message}</p>}
        <div className="row">
          <button className="primary" type="submit">修改密码</button>
          <button className="ghost" type="button" onClick={onLogout}>退出登录</button>
        </div>
      </form>

      <section className="panel" data-testid="upgrade-settings">
        <h3>升级</h3>
        <p className="hint">当前版本：{upgrade?.version || '开发构建'}。{upgrade?.latestVersion ? `已发布版本：${upgrade.latestVersion}。` : '正在查看已发布镜像。'}</p>
        {upgrade?.updateAvailable && <p className="hint">发现新版本。升级不会删除数据卷。</p>}
        {upgrade && !upgrade.updateAvailable && !upgrade.checkError && upgrade.revision && <p className="hint">当前已是已发布的版本。</p>}
        {upgrade?.checkError && <p className="hint">暂时无法比较版本：{upgrade.checkError}</p>}
        <p className="hint">{upgrade?.helper ? '升级助手已连接。开始升级会拉取已发布镜像并重建容器，数据卷会保留。' : '升级助手没有连上，所以这里还不能开始升级。重新运行安装命令或 docker compose up -d 后即可。在此之前可以在服务器上执行：'}</p>
        <pre className="upgrade-cmd">{(upgrade?.commands || [
          'curl -fsSL https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/install-docker.sh | bash',
          'docker compose pull && docker compose up -d',
        ]).join('\n')}</pre>
        {upgradeError && <p className="error">{upgradeError}</p>}
        {upgradeMessage && <p className="hint">{upgradeMessage}</p>}
        {upgrade?.helper && (
          <button className="primary" type="button" data-testid="upgrade-start" disabled={upgrading} onClick={async () => {
            setUpgrading(true);
            setUpgradeError('');
            try {
              const result = await api<{ message: string }>('/api/system/upgrade', { method: 'POST' });
              setUpgradeMessage(result.message);
            } catch (err: any) {
              setUpgradeError(err.message);
            } finally {
              setUpgrading(false);
            }
          }}>{upgrading ? '正在请求升级…' : '开始升级'}</button>
        )}
      </section>

      <section className="panel" data-testid="theme-settings">
        <h3>外观</h3>
        <p className="hint">未选择皮肤时跟随系统浅色或深色。Ctrl+Shift+Y 可以轮换。</p>
        <div className="theme-grid">
          <button className={`theme-card ${themeId === 'system' ? 'active' : ''}`} onClick={() => onTheme('system')}>
            <span className="swatch" style={{ background: '#c5d0de' }}><b style={{ background: '#f3f6fb' }} /><em><i style={{ background: '#007aff' }} /></em></span>
            跟随系统
          </button>
          {BUILTIN_THEMES.map((theme) => (
            <button key={theme.id} className={`theme-card ${themeId === theme.id ? 'active' : ''}`} onClick={() => onTheme(theme.id)}>
              <span className="swatch" style={{ background: theme.background, color: theme.text }}><b style={{ background: theme.sidebar }} /><em><i style={{ background: theme.accent }} /></em></span>
              {theme.name}
            </button>
          ))}
          {customThemes.map((theme) => (
            <button key={theme.id} className={`theme-card ${themeId === theme.id ? 'active' : ''}`} onClick={() => onTheme(theme.id)}>
              <span className="swatch" style={{ background: theme.background, color: theme.text }}><b style={{ background: theme.sidebar }} /><em><i style={{ background: theme.accent }} /></em></span>
              {theme.name}
            </button>
          ))}
        </div>
        <div className="split theme-editor">
          <div className="stack">
            <label><span>名称</span><input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label><span>深浅</span>
              <select value={draft.appearance} onChange={(event) => setDraft({ ...draft, appearance: event.target.value as 'light' | 'dark' })}>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </label>
            {([
              ['accent', '强调色'],
              ['background', '背景'],
              ['sidebar', '侧边栏'],
              ['text', '文字'],
            ] as const).map(([key, label]) => (
              <label key={key}><span>{label}</span><input type="color" value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>
            ))}
            <label><span>圆角 {draft.radius}px</span><input type="range" min={0} max={28} value={draft.radius} onChange={(event) => setDraft({ ...draft, radius: Number(event.target.value) })} /></label>
            <label><span>字号 {draft.fontSize}px</span><input type="range" min={12} max={22} value={draft.fontSize} onChange={(event) => setDraft({ ...draft, fontSize: Number(event.target.value) })} /></label>
            <div className="row">
              <button className="primary" type="button" onClick={() => saveTheme().catch((err: any) => setError(err.message))}>保存为皮肤</button>
              <button className="ghost" type="button" onClick={() => {
                const base = BUILTIN_THEMES.find((theme) => theme.id === themeId) || customThemes.find((theme) => theme.id === themeId) || BUILTIN_THEMES[0];
                setDraft({ ...base, id: '', name: `${base.name} 副本`, custom: true });
              }}>从当前复制</button>
              {customThemes.some((theme) => theme.id === themeId) && (
                <button className="danger" type="button" onClick={async () => {
                  await api(`/api/themes/${themeId}`, { method: 'DELETE' });
                  await onThemes();
                  await onTheme('system');
                }}>删除当前自定义皮肤</button>
              )}
            </div>
          </div>
          <div className="theme-preview" data-testid="theme-preview" style={{ background: preview.background, color: preview.text, borderRadius: preview.radius }}>
            <div style={{ background: preview.sidebar, padding: 12, borderRadius: preview.radius }}>侧边栏</div>
            <strong style={{ color: preview.accent }}>实时预览</strong>
            <p>字号 {preview.fontSize}px，圆角 {preview.radius}px</p>
          </div>
        </div>
      </section>

      <section className="panel">
        <h3>登录会话</h3>
        <p className="hint">网页使用 HttpOnly、SameSite=Strict 的 Cookie，脚本读不到。扩展使用单独的令牌，可以在这里作废。令牌在服务器上只存哈希。</p>
        <button className="ghost" type="button" onClick={async () => {
          await api('/api/auth/revoke-extensions', { method: 'POST' });
          setMessage('已作废全部扩展登录');
          setSessions(await api('/api/auth/sessions'));
        }}>作废全部扩展令牌</button>
        <ul>
          {sessions.map((session) => (
            <li key={session.id || session.createdAt}>
              {session.kind === 'extension' ? '扩展' : '网页'}
              {session.current ? '（当前）' : ''}
              {session.id && !session.current && <button className="tiny" onClick={async () => {
                await api(`/api/auth/sessions/${session.id}`, { method: 'DELETE' });
                setSessions(await api('/api/auth/sessions'));
              }}>作废</button>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
