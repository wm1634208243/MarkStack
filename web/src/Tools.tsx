import { useEffect, useState } from 'react';
import { api, download } from './api';

export function Tools() {
  const [groups, setGroups] = useState<any[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');

  async function load() {
    setGroups(await api('/api/maintenance/duplicates'));
  }

  useEffect(() => { load().catch((err: any) => setError(err.message)); }, []);

  async function run(action: () => Promise<void>) {
    setError('');
    try {
      await action();
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <div data-testid="tools-view">
      <div className="main-head">
        <div>
          <h2>整理</h2>
          <p className="muted">重复链接、失效检查、页面存档，以及整库备份。存档文字保存在数据库里，会跟着备份一起走。</p>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {message && <p className="hint">{message}</p>}
      <section className="panel stack">
        <h3>备份与恢复</h3>
        <div className="row">
          <button className="primary" onClick={() => run(() => download('/api/export/backup', 'markstack-backup.json'))}>下载整库备份</button>
          <button className="ghost" onClick={() => run(() => download('/api/export/bookmarks.html', 'bookmarks.html'))}>导出书签 HTML</button>
          <button className="ghost" onClick={() => run(() => download('/api/export/notes.md', 'notes.md'))}>导出笔记 Markdown</button>
        </div>
        <label>
          <span>从备份恢复</span>
          <input data-testid="backup-file" type="file" accept="application/json" onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            const payload = JSON.parse(await file.text());
            (window as any).__markstackBackup = payload;
            setMessage(`已读取备份，包含 ${(payload.library?.bookmarks || []).length} 条书签记录。选择合并或替换。`);
          }} />
        </label>
        <div className="row">
          <button className="ghost" onClick={() => run(async () => {
            const payload = (window as any).__markstackBackup;
            if (!payload) throw new Error('请先选择备份文件');
            await api('/api/import/backup', { method: 'POST', body: { ...payload, mode: 'merge' } });
            setMessage('已按标识合并到当前库。');
          })}>合并</button>
          <input data-testid="replace-confirm" placeholder="输入 REPLACE 以确认替换" value={confirm} onChange={(event) => setConfirm(event.target.value)} />
          <button className="danger" onClick={() => run(async () => {
            const payload = (window as any).__markstackBackup;
            if (!payload) throw new Error('请先选择备份文件');
            if (confirm !== 'REPLACE') throw new Error('请输入 REPLACE');
            if (!window.confirm('这会清空当前书签、笔记和皮肤，再用备份替换。账号密码不会变。')) return;
            await api('/api/import/backup', { method: 'POST', body: { ...payload, mode: 'replace', confirm: 'REPLACE' } });
            setMessage('已用备份替换当前库。请刷新页面。');
          })}>替换当前库</button>
        </div>
      </section>
      <section className="panel stack">
        <h3>失效链接与存档</h3>
        <div className="row">
          <button className="ghost" onClick={() => run(async () => {
            const result = await api<any>('/api/maintenance/check-links', { method: 'POST', body: {} });
            setMessage(`已检查 ${result.checked} 条。内网和元数据地址会被拒绝，不会去请求。`);
          })}>检查链接</button>
        </div>
        <p className="hint">页面存档会在扩展快速保存或书签卡片的「存档」里抓取公开网页正文。本机、内网和云元数据地址会被拒绝。</p>
      </section>
      <section className="panel">
        <h3>重复链接</h3>
        {groups.length === 0 && <p className="empty">没有重复的网址。</p>}
        {groups.map((group) => (
          <div key={group[0].url} className="stack" data-testid="duplicate-group">
            <p>{group[0].url}</p>
            {group.map((item: any, index: number) => (
              <div key={item.id} className="row">
                <span>{item.title}</span>
                {index > 0 && <button className="tiny" onClick={() => run(async () => {
                  await api('/api/maintenance/merge', { method: 'POST', body: { keepId: group[0].id, dropIds: [item.id] } });
                  await load();
                })}>并入第一条并移入回收站</button>}
              </div>
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}
