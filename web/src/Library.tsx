import { useEffect, useMemo, useState } from 'react';
import { api } from './api';

const SPECIAL_LABEL = { toolbar: '书签栏', other: '其他书签', mobile: '移动书签' };

function hostOf(url: any) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

function hue(text: any) {
  let hash = 0;
  for (const char of text) hash = (hash * 33 + char.charCodeAt(0)) % 360;
  return hash;
}

function byPosition(a: any, b: any) {
  return a.position - b.position || String(a.name || a.title).localeCompare(String(b.name || b.title), 'zh');
}

export function Library({ data, onChanged, onError, mode = 'all' }: { data: any; onChanged: () => Promise<void>; onError: (message: string) => void; mode?: string }) {
  const [folderId, setFolderId] = useState('all');
  const [tag, setTag] = useState('');
  const [listId, setListId] = useState('');
  const [dialog, setDialog] = useState<any>(null);
  const [menuId, setMenuId] = useState('');
  const [pickedId, setPickedId] = useState('');

  useEffect(() => {
    const open = () => setDialog({ type: 'bookmark' });
    window.addEventListener('markstack:new-bookmark', open);
    return () => window.removeEventListener('markstack:new-bookmark', open);
  }, []);

  const folders = data.folders;
  const roots = folders.filter((folder: any) => folder.special).sort(byPosition);
  const selected = folders.find((folder: any) => folder.id === folderId);
  const childFolders = folders.filter((folder: any) => folder.parentId === (selected?.id || null) && !folder.special).sort(byPosition);

  const bookmarks = useMemo(() => {
    let rows = [...data.bookmarks];
    if (listId) {
      const list = data.lists.find((item: any) => item.id === listId);
      const ids = new Set(list?.bookmarkIds || []);
      rows = rows.filter((bookmark: any) => ids.has(bookmark.id));
    } else if (folderId !== 'all') {
      rows = rows.filter((bookmark: any) => bookmark.folderId === folderId);
    }
    if (tag) rows = rows.filter((bookmark: any) => bookmark.tags.includes(tag));
    if (mode === 'unread') rows = rows.filter((bookmark: any) => !bookmark.read);
    return rows.sort((a: any, b: any) => Number(b.pinned) - Number(a.pinned) || byPosition(a, b));
  }, [data.bookmarks, data.lists, folderId, listId, tag, mode]);

  const picked = bookmarks.find((bookmark: any) => bookmark.id === pickedId) || bookmarks[0] || null;

  const title = listId
    ? (data.lists.find((list: any) => list.id === listId)?.name || '清单')
    : (selected?.name || '全部书签');

  async function run(action: any) {
    try {
      await action();
      setDialog(null);
      await onChanged();
    } catch (error: any) {
      onError(error.message);
    }
  }

  return (
    <div>
      <div className="main-head">
        <div>
          <h2>{title}</h2>
          <p className="muted">{bookmarks.length} 个书签</p>
        </div>
        <div className="row">
          {selected && !selected.special && (
            <>
              <button className="ghost" onClick={() => {
                const name = window.prompt('文件夹名称', selected.name);
                if (!name?.trim() || name.trim() === selected.name) return;
                run(() => api(`/api/folders/${selected.id}`, { method: 'PATCH', body: { name: name.trim() } }));
              }}>重命名</button>
              <button className="danger" onClick={() => {
                if (!window.confirm(`删除文件夹「${selected.name}」及其里面的书签？`)) return;
                run(async () => {
                  await api(`/api/folders/${selected.id}`, { method: 'DELETE' });
                  setFolderId('all');
                });
              }}>删除文件夹</button>
            </>
          )}
          <button className="ghost" onClick={() => setDialog({ type: 'folder' })}>新建文件夹</button>
          <button className="primary" data-testid="new-bookmark" onClick={() => setDialog({ type: 'bookmark' })}>新建书签</button>
          <label className="ghost" style={{ display: 'inline-flex', alignItems: 'center' }}>
            导入 HTML
            <input
              data-testid="import-html"
              type="file"
              accept=".html,text/html"
              hidden
              onChange={async (event: any) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                const html = await file.text();
                await run(async () => {
                  const result = await api('/api/import/html', { method: 'POST', body: { html } });
                  onError('');
                  window.alert(`导入完成：新增 ${result.bookmarksCreated} 个书签，更新 ${result.bookmarksUpdated} 个，新建 ${result.foldersCreated} 个文件夹。`);
                });
              }}
            />
          </label>
        </div>
      </div>
      <div className="library">
        <div className="panel">
          <button className={`tree-btn ${folderId === 'all' && !listId ? 'active' : ''}`} onClick={() => { setFolderId('all'); setListId(''); }}>全部书签</button>
          <div className="tree">
            {roots.map((folder: any) => (
              <FolderNode
                key={folder.id}
                folder={folder}
                folders={folders}
                selectedId={listId ? '' : folderId}
                onSelect={(id: any) => { setFolderId(id); setListId(''); }}
              />
            ))}
          </div>
          <h2>标签</h2>
          <div className="chips">
            {data.tags.length === 0 && <span className="hint">还没有标签</span>}
            {data.tags.map((item: any) => (
              <button key={item.id} className={`chip ${tag === item.name ? 'active' : ''}`} onClick={() => setTag(tag === item.name ? '' : item.name)}>
                {item.name} {item.count}
              </button>
            ))}
          </div>
          <h2>清单</h2>
          <div className="tree">
            {data.lists.map((list: any) => (
              <button key={list.id} className={`tree-btn ${listId === list.id ? 'active' : ''}`} onClick={() => { setListId(list.id); setFolderId('all'); }}>
                {list.name}
              </button>
            ))}
          </div>
          <button className="tiny" onClick={() => setDialog({ type: 'list' })}>新建清单</button>
        </div>
        <div className="workspace">
          {folderId !== 'all' && childFolders.length > 0 && (
            <div className="folder-row">
              {childFolders.map((folder: any) => (
                <button key={folder.id} className="chip" onClick={() => setFolderId(folder.id)}>{folder.name}</button>
              ))}
            </div>
          )}
          {bookmarks.length === 0 ? (
            <div className="empty-stage">
              <div className="empty-mark" aria-hidden="true" />
              <strong>这里还没有书签</strong>
              <p>新建一条、导入 HTML，或用扩展保存当前页面。</p>
            </div>
          ) : (
            <div className="cards">
              {bookmarks.map((bookmark: any) => (
                <article key={bookmark.id} className={`card ${picked?.id === bookmark.id ? 'is-picked' : ''}`} data-testid="bookmark-card" onClick={() => setPickedId(bookmark.id)}>
                  <div className="card-top">
                    <div className="avatar" style={{ background: `hsl(${hue(hostOf(bookmark.url))} 42% 32%)` }}>
                      {(hostOf(bookmark.url)[0] || 'M').toUpperCase()}
                    </div>
                    <button className="card-open" onClick={() => openHttp(bookmark)}>
                      <h3>{bookmark.title}</h3>
                      <p>{hostOf(bookmark.url)}</p>
                    </button>
                    <div className="menu">
                      <button className="icon-btn" aria-label="更多操作" aria-expanded={menuId === bookmark.id} onClick={() => setMenuId(menuId === bookmark.id ? '' : bookmark.id)}>···</button>
                      {menuId === bookmark.id && (
                        <div className="menu-pop" role="menu">
                          <button type="button" onClick={() => { setMenuId(''); openHttp(bookmark); }}>打开</button>
                          <button type="button" onClick={() => { setMenuId(''); run(() => api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body: { pinned: !bookmark.pinned } })); }}>{bookmark.pinned ? '取消置顶' : '置顶'}</button>
                          <button type="button" onClick={() => { setMenuId(''); run(() => api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body: { read: !bookmark.read } })); }}>{bookmark.read ? '标为未读' : '标为已读'}</button>
                          <button type="button" onClick={() => { setMenuId(''); run(async () => { await api(`/api/bookmarks/${bookmark.id}/archive`, { method: 'POST' }); }); }}>存档</button>
                          <button type="button" onClick={() => { setMenuId(''); setDialog({ type: 'bookmark', bookmark }); }}>编辑</button>
                          <button type="button" onClick={() => { setMenuId(''); run(() => api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body: { browserSync: !bookmark.browserSync } })); }}>{bookmark.browserSync === false ? '同步到浏览器' : '仅保留在网页'}</button>
                          <button type="button" onClick={() => { setMenuId(''); move(bookmark, -1); }}>上移</button>
                          <button type="button" onClick={() => { setMenuId(''); move(bookmark, 1); }}>下移</button>
                          <button type="button" className="danger" onClick={() => { setMenuId(''); remove(bookmark); }}>删除</button>
                        </div>
                      )}
                    </div>
                  </div>
                  {bookmark.description && <p className="clamp">{bookmark.description}</p>}
                  {bookmark.note && <p className="clamp">附注：{bookmark.note}</p>}
                  <div className="tags">
                    {bookmark.tags.map((name: any) => <span key={name} className="tag">{name}</span>)}
                    {bookmark.pinned && <span className="tag pin">置顶</span>}
                    {bookmark.linkStatus === 'broken' && <span className="tag bad">失效</span>}
                    {!bookmark.read && <span className="tag">未读</span>}
                    {bookmark.hasArchive && <span className="tag">已存档</span>}
                    {bookmark.browserSync === false && <span className="tag web-only">仅网页</span>}
                  </div>
                </article>
              ))}
              <div className="list-foot">共 {bookmarks.length} 条 · 点一条查看右侧详情</div>
            </div>
          )}
          <aside className="inspector" data-testid="bookmark-inspector">
            {picked ? (
              <>
                <div className="inspector-hero">
                  <div className="avatar lg" style={{ background: `hsl(${hue(hostOf(picked.url))} 42% 32%)` }}>{(hostOf(picked.url)[0] || 'M').toUpperCase()}</div>
                  <h3>{picked.title}</h3>
                  <p className="muted">{hostOf(picked.url)}</p>
                </div>
                <dl className="meta">
                  <div><dt>地址</dt><dd>{picked.url}</dd></div>
                  <div><dt>同步</dt><dd>{picked.browserSync === false ? '只保存在 MarkStack' : '会同步到浏览器书签'}</dd></div>
                  <div><dt>状态</dt><dd>{[picked.read ? '已读' : '未读', picked.pinned ? '置顶' : '', picked.hasArchive ? '已存档' : ''].filter(Boolean).join(' · ')}</dd></div>
                </dl>
                {picked.description && <p>{picked.description}</p>}
                {picked.note && <p>附注：{picked.note}</p>}
                <div className="tags">
                  {picked.browserSync === false && <span className="tag web-only">仅网页</span>}
                  {picked.tags?.map((name: string) => <span key={name} className="tag">{name}</span>)}
                </div>
                <div className="inspector-actions">
                  <button className="primary" type="button" onClick={() => openHttp(picked)}>打开链接</button>
                  <button className="ghost" type="button" onClick={() => setDialog({ type: 'bookmark', bookmark: picked })}>编辑</button>
                  <button className="ghost" type="button" onClick={() => run(() => api(`/api/bookmarks/${picked.id}`, { method: 'PATCH', body: { browserSync: picked.browserSync === false } }))}>{picked.browserSync === false ? '同步到浏览器' : '仅保留在网页'}</button>
                  <button className="ghost" type="button" onClick={() => run(() => api(`/api/bookmarks/${picked.id}/archive`, { method: 'POST' }))}>抓取存档</button>
                  <button className="danger" type="button" onClick={() => remove(picked)}>删除</button>
                </div>
              </>
            ) : (
              <div className="empty-stage">
                <strong>选择一条书签</strong>
                <p>详情、同步方式和存档会显示在这里。</p>
              </div>
            )}
          </aside>
        </div>
      </div>
      {dialog && (
        <Dialog
          dialog={dialog}
          folders={folders}
          lists={data.lists}
          defaultFolderId={folderId === 'all' ? (roots[0]?.id || '') : folderId}
          onClose={() => setDialog(null)}
          onSubmit={run}
        />
      )}
    </div>
  );

  function openHttp(bookmark: any) {
    run(() => api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body: { read: true } }));
    const url = bookmark.url;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        window.open(parsed.href, '_blank', 'noopener,noreferrer');
      }
    } catch {
      onError('这个链接无法在网页里打开');
    }
  }

  async function remove(bookmark: any) {
    if (!window.confirm(`删除书签「${bookmark.title}」？同步开启时，浏览器里的对应书签也会删除。`)) return;
    await run(() => api(`/api/bookmarks/${bookmark.id}`, { method: 'DELETE' }));
  }

  async function move(bookmark: any, direction: any) {
    const siblings = data.bookmarks.filter((item: any) => item.folderId === bookmark.folderId).sort(byPosition);
    const index = siblings.findIndex((item: any) => item.id === bookmark.id);
    const target = siblings[index + direction];
    if (!target) return;
    await run(async () => {
      if (bookmark.position === target.position) {
        await api(`/api/bookmarks/${bookmark.id}`, {
          method: 'PATCH',
          body: { position: Math.max(0, target.position + direction) },
        });
        return;
      }
      await api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body: { position: target.position } });
      await api(`/api/bookmarks/${target.id}`, { method: 'PATCH', body: { position: bookmark.position } });
    });
  }
}

function FolderNode({ folder, folders, selectedId, onSelect, depth = 0 }: any) {
  const children = folders.filter((item: any) => item.parentId === folder.id).sort(byPosition);
  return (
    <div className="folder-node">
      <button className={`tree-btn ${selectedId === folder.id ? 'active' : ''}`} style={{ paddingLeft: 10 + depth * 12 }} onClick={() => onSelect(folder.id)}>
        {folder.special ? (SPECIAL_LABEL[folder.special as keyof typeof SPECIAL_LABEL] || folder.name) : folder.name}
      </button>
      {children.length > 0 && (
        <div className="tree-children">
          {children.map((child: any) => (
            <FolderNode key={child.id} folder={child} folders={folders} selectedId={selectedId} onSelect={onSelect} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function Dialog({ dialog, folders, lists, defaultFolderId, onClose, onSubmit }: any) {
  const bookmark = dialog.bookmark;
  const [title, setTitle] = useState(bookmark?.title || '');
  const [url, setUrl] = useState(bookmark?.url || '');
  const [description, setDescription] = useState(bookmark?.description || '');
  const [note, setNote] = useState(bookmark?.note || '');
  const [folderId, setFolderId] = useState(bookmark?.folderId || defaultFolderId);
  const [tags, setTags] = useState((bookmark?.tags || []).join(', '));
  const [name, setName] = useState('');
  const [picked, setPicked] = useState(new Set(bookmark?.listIds || []));

  const folderChoices = folders.filter((folder: any) => !folder.special || true);

  async function saveBookmark(event: any) {
    event.preventDefault();
    const body = {
      title,
      url,
      description,
      note,
      folderId,
      tags: tags.split(/[,，]/).map((item: any) => item.trim()).filter(Boolean),
    };
    await onSubmit(async () => {
      const saved = bookmark
        ? await api(`/api/bookmarks/${bookmark.id}`, { method: 'PATCH', body })
        : await api('/api/bookmarks', { method: 'POST', body });
      const id = saved.id;
      for (const list of lists) {
        const has = bookmark?.listIds?.includes(list.id);
        const want = picked.has(list.id);
        if (want && !has) await api(`/api/lists/${list.id}/items`, { method: 'POST', body: { bookmarkId: id } });
        if (!want && has) await api(`/api/lists/${list.id}/items/${id}`, { method: 'DELETE' });
      }
    });
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <form className="modal stack" onMouseDown={(event: any) => event.stopPropagation()} onSubmit={dialog.type === 'bookmark' ? saveBookmark : async (event: any) => {
        event.preventDefault();
        if (dialog.type === 'folder') {
          await onSubmit(() => api('/api/folders', { method: 'POST', body: { parentId: folderId, name } }));
        } else {
          await onSubmit(() => api('/api/lists', { method: 'POST', body: { name } }));
        }
      }}>
        <h2 style={{ margin: 0 }}>{dialog.type === 'bookmark' ? (bookmark ? '编辑书签' : '新建书签') : dialog.type === 'folder' ? '新建文件夹' : '新建清单'}</h2>
        {dialog.type === 'bookmark' ? (
          <>
            <label><span>标题</span><input value={title} onChange={(event: any) => setTitle(event.target.value)} required /></label>
            <label><span>链接</span><input value={url} onChange={(event: any) => setUrl(event.target.value)} required /></label>
            <label><span>描述</span><input value={description} onChange={(event: any) => setDescription(event.target.value)} /></label>
            <label>
              <span>文件夹</span>
              <select value={folderId} onChange={(event: any) => setFolderId(event.target.value)}>
                {folderChoices.map((folder: any) => <option key={folder.id} value={folder.id}>{folder.special ? SPECIAL_LABEL[folder.special as keyof typeof SPECIAL_LABEL] : folder.name}</option>)}
              </select>
            </label>
            <label><span>标签，用逗号分隔</span><input value={tags} onChange={(event: any) => setTags(event.target.value)} /></label>
            <label><span>附注</span><textarea style={{ minHeight: 90 }} value={note} onChange={(event: any) => setNote(event.target.value)} /></label>
            {lists.length > 0 && (
              <div className="stack">
                <span className="muted">加入清单</span>
                {lists.map((list: any) => (
                  <label key={list.id} className="row">
                    <input
                      type="checkbox"
                      checked={picked.has(list.id)}
                      onChange={(event: any) => {
                        const next = new Set(picked);
                        if (event.target.checked) next.add(list.id);
                        else next.delete(list.id);
                        setPicked(next);
                      }}
                    />
                    {list.name}
                  </label>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <label><span>名称</span><input value={name} onChange={(event: any) => setName(event.target.value)} required /></label>
            {dialog.type === 'folder' && (
              <label>
                <span>上级文件夹</span>
                <select value={folderId} onChange={(event: any) => setFolderId(event.target.value)}>
                  {folders.map((folder: any) => <option key={folder.id} value={folder.id}>{folder.special ? SPECIAL_LABEL[folder.special as keyof typeof SPECIAL_LABEL] : folder.name}</option>)}
                </select>
              </label>
            )}
          </>
        )}
        <div className="row">
          <button className="primary" type="submit">保存</button>
          <button className="ghost" type="button" onClick={onClose}>取消</button>
        </div>
      </form>
    </div>
  );
}
