import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { diffLines } from '../../shared/diff';
import { renderMarkdown } from './markdown';

export function Notes({ data, selectedId, onSelect, onChanged, onError }: { data: any; selectedId: string; onSelect: (id: string) => void; onChanged: () => Promise<void>; onError: (message: string) => void }) {
  const [notebookId, setNotebookId] = useState(data.notebooks[0]?.id || '');
  const [draft, setDraft] = useState<any>(null);
  const [status, setStatus] = useState('');
  const [versions, setVersions] = useState<any[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const notes = useMemo(() => {
    const rows = data.notes.filter((note: any) => !notebookId || note.notebookId === notebookId);
    return rows.sort((a: any, b: any) => b.updatedAt - a.updatedAt);
  }, [data.notes, notebookId]);

  const activeId = selectedId || draft?.id || '';
  const selected = data.notes.find((note: any) => note.id === activeId) || notes[0] || null;

  useEffect(() => {
    if (!selected) {
      setDraft(null);
      return;
    }
    setDraft({ id: selected.id, title: selected.title, content: selected.content, notebookId: selected.notebookId });
    api(`/api/notes/${selected.id}/versions`).then(setVersions).catch(() => setVersions([]));
  }, [selected?.id, selected?.updatedAt]);

  useEffect(() => {
    const onCreate = () => { createNote(); };
    window.addEventListener('markstack:new-note', onCreate);
    return () => window.removeEventListener('markstack:new-note', onCreate);
  });

  async function run(action: any) {
    try {
      await action();
      setStatus('');
      await onChanged();
    } catch (error: any) {
      onError(error.message);
    }
  }

  async function createNote() {
    await run(async () => {
      const note = await api('/api/notes', {
        method: 'POST',
        body: { title: '未命名笔记', content: '', notebookId: notebookId || null },
      });
      onSelect(note.id);
    });
  }

  async function save() {
    if (!draft?.id) return;
    await run(async () => {
      await api(`/api/notes/${draft.id}`, {
        method: 'PATCH',
        body: { title: draft.title, content: draft.content, notebookId: draft.notebookId || null },
      });
      setStatus('已保存');
    });
  }

  return (
    <div>
      <div className="main-head">
        <div>
          <h2>笔记</h2>
          <p className="muted">独立的 Markdown 备忘，会和书签一起被搜索到。</p>
        </div>
        <div className="row">
          <button className="ghost" onClick={async () => {
            const name = window.prompt('笔记本名称');
            if (!name?.trim()) return;
            await run(() => api('/api/notebooks', { method: 'POST', body: { name: name.trim() } }));
          }}>新建笔记本</button>
          <button className="primary" data-testid="new-note" onClick={createNote}>新建笔记</button>
        </div>
      </div>
      <div className="notes">
        <div className="note-list">
          <label>
            <span>笔记本</span>
            <select value={notebookId} onChange={(event: any) => setNotebookId(event.target.value)}>
              <option value="">全部</option>
              {data.notebooks.map((notebook: any) => <option key={notebook.id} value={notebook.id}>{notebook.name}</option>)}
            </select>
          </label>
          {notes.length === 0 && <div className="empty">还没有笔记。</div>}
          {notes.map((note: any) => (
            <button key={note.id} className={`note-item ${selected?.id === note.id ? 'active' : ''}`} onClick={() => onSelect(note.id)}>
              <strong>{note.title || '未命名笔记'}</strong>
              <span className="muted">{note.content.replace(/\s+/g, ' ').slice(0, 42) || '空白笔记'}</span>
            </button>
          ))}
        </div>
        <div className="editor-wrap">
          {draft ? (
            <>
              <div className="note-head">
                <input className="note-title" data-testid="note-title" value={draft.title} onChange={(event: any) => setDraft({ ...draft, title: event.target.value })} />
                <div className="row">
                  <select value={draft.notebookId || ''} onChange={(event: any) => setDraft({ ...draft, notebookId: event.target.value })}>
                    <option value="">未分类</option>
                    {data.notebooks.map((notebook: any) => <option key={notebook.id} value={notebook.id}>{notebook.name}</option>)}
                  </select>
                  <button className="ghost" data-testid="note-history" type="button" onClick={() => setShowHistory((value: any) => !value)}>历史</button>
                  <button className="danger" onClick={async () => {
                    if (!window.confirm(`删除笔记「${draft.title}」？`)) return;
                    await run(() => api(`/api/notes/${draft.id}`, { method: 'DELETE' }));
                    onSelect('');
                  }}>删除</button>
                  <button className="primary" onClick={save}>保存</button>
                  {status && <span className="muted">{status}</span>}
                </div>
              </div>
              <div className="mdbar" data-testid="markdown-toolbar">
                {[
                  [['粗体', '**', '**'], ['斜体', '*', '*'], ['删除线', '~~', '~~'], ['代码', '`', '`']],
                  [['链接', '[', '](https://)'], ['图片', '![', '](https://)']],
                  [['引用', '\n> ', ''], ['列表', '\n- ', ''], ['任务', '\n- [ ] ', ''], ['表格', '\n| 列 | 列 |\n| --- | --- |\n|  |  |\n', ''], ['分隔线', '\n---\n', '']],
                ].map((group, groupIndex) => (
                  <span key={groupIndex} className="mdbar-group">
                    {group.map(([label, before, after]) => (
                      <button key={label} type="button" onClick={() => wrap(before, after)}>{label}</button>
                    ))}
                  </span>
                ))}
              </div>
              {showHistory && (
                <div className="panel" data-testid="note-history-panel">
                  {versions.length === 0 && <p className="empty">还没有历史版本。</p>}
                  {versions.map((version: any) => {
                    const lines = diffLines(version.content || '', draft.content || '');
                    return (
                      <details key={version.id}>
                        <summary>{version.title} · {new Date(version.createdAt).toLocaleString('zh-CN')}</summary>
                        <div className="diff">
                          {lines.some((line: any) => line.type !== 'same') ? lines.filter((line: any) => line.type !== 'same').slice(0, 40).map((line: any, index: any) => (
                            <div key={index} className={line.type === 'add' ? 'add' : 'del'}>{line.type === 'add' ? '+' : '-'} {line.text}</div>
                          )) : <p className="hint">与当前内容相同</p>}
                        </div>
                        <button className="tiny" type="button" onClick={() => run(async () => {
                          const restored = await api<any>(`/api/notes/${draft.id}/versions/${version.id}/restore`, { method: 'POST' });
                          setDraft({ ...draft, title: restored.title, content: restored.content });
                        })}>恢复此版本</button>
                      </details>
                    );
                  })}
                </div>
              )}
              <div className="split">
                <div className="doc">
                  <div className="doc-label">原稿</div>
                  <textarea
                    ref={editorRef}
                    data-testid="note-editor"
                    value={draft.content}
                    onChange={(event: any) => setDraft({ ...draft, content: event.target.value })}
                    onKeyDown={(event: any) => {
                      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                        event.preventDefault();
                        save();
                      }
                    }}
                    placeholder="用 Markdown 写笔记"
                  />
                </div>
                <div className="doc">
                  <div className="doc-label">预览</div>
                  <div className="preview paper" data-testid="note-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(draft.content) }} />
                </div>
              </div>
            </>
          ) : <div className="empty">选择或新建一篇笔记。</div>}
        </div>
      </div>
    </div>
  );

  function wrap(before: string, after: string) {
    const el = editorRef.current;
    if (!el || !draft) return;
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const selected = draft.content.slice(start, end);
    const next = `${draft.content.slice(0, start)}${before}${selected}${after}${draft.content.slice(end)}`;
    setDraft({ ...draft, content: next });
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = start + before.length;
      el.selectionEnd = start + before.length + selected.length;
    });
  }
}
