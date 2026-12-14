import { useEffect, useState } from 'react';
import { api } from './api';

type TrashData = {
  bookmarks: Array<{ id: string; title: string; url: string; folderName: string; deletedAt: number }>;
  notes: Array<{ id: string; title: string; deletedAt: number }>;
};

export function Trash({ onChanged }: { onChanged: () => Promise<void> }) {
  const [trash, setTrash] = useState<TrashData>({ bookmarks: [], notes: [] });
  const [error, setError] = useState('');

  async function load() {
    setTrash(await api<TrashData>('/api/trash'));
  }

  useEffect(() => { load().catch((err: any) => setError(err.message)); }, []);

  async function act(path: string, method: string) {
    await api(path, { method });
    await load();
    await onChanged();
  }

  return (
    <div data-testid="trash-view">
      <div className="main-head">
        <div>
          <h2>回收站</h2>
          <p className="muted">删除会先放在这里。从浏览器同步过来的删除也只是标记删除，恢复后下次同步会把书签放回浏览器。</p>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <h3>书签</h3>
      {trash.bookmarks.length === 0 && <p className="empty">没有已删除的书签。</p>}
      <div className="stack">
        {trash.bookmarks.map((item) => (
          <div key={item.id} className="card" data-testid="trash-bookmark">
            <strong>{item.title}</strong>
            <p>{item.url}</p>
            <div className="row">
              <button className="tiny" onClick={() => act(`/api/trash/bookmarks/${item.id}/restore`, 'POST')}>恢复</button>
              <button className="tiny danger" onClick={() => {
                if (window.confirm('彻底删除后，网页里不能再恢复。若浏览器里还留着它，下次同步可能把它当作新书签再推上来。')) {
                  act(`/api/trash/bookmarks/${item.id}`, 'DELETE');
                }
              }}>彻底删除</button>
            </div>
          </div>
        ))}
      </div>
      <h3>笔记</h3>
      {trash.notes.length === 0 && <p className="empty">没有已删除的笔记。</p>}
      <div className="stack">
        {trash.notes.map((item) => (
          <div key={item.id} className="card" data-testid="trash-note">
            <strong>{item.title}</strong>
            <div className="row">
              <button className="tiny" onClick={() => act(`/api/trash/notes/${item.id}/restore`, 'POST')}>恢复</button>
              <button className="tiny danger" onClick={() => act(`/api/trash/notes/${item.id}`, 'DELETE')}>彻底删除</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
