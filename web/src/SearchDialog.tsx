import { useEffect, useRef, useState } from 'react';
import { api } from './api';

function Highlight({ text, query }: { text?: string; query: string }) {
  const source = text || '';
  const needle = query.trim();
  if (!needle) return source;
  const index = source.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return source;
  return (
    <>
      {source.slice(0, index)}
      <mark>{source.slice(index, index + needle.length)}</mark>
      {source.slice(index + needle.length)}
    </>
  );
}

export function SearchDialog({ onClose, onOpenBookmark, onOpenNote }: { onClose: () => void; onOpenBookmark: (result?: any) => void; onOpenNote: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const handle = setTimeout(async () => {
      if (!query.trim()) {
        setResults([]);
        return;
      }
      try {
        const data = await api(`/api/search?q=${encodeURIComponent(query.trim())}`);
        setResults(data.results);
        setActive(0);
        setError('');
      } catch (err: any) {
        setError(err.message);
      }
    }, 120);
    return () => clearTimeout(handle);
  }, [query]);

  function choose(result: any) {
    if (!result) return;
    if (result.kind === 'note') onOpenNote(result.id);
    else {
      if (result.url && /^https?:/i.test(result.url)) window.open(result.url, '_blank', 'noopener,noreferrer');
      onOpenBookmark(result);
    }
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label="全局搜索"
        data-testid="search-dialog"
        onMouseDown={(event: any) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          data-testid="search-input"
          placeholder="搜索标题、链接、描述、标签、附注和笔记"
          value={query}
          onChange={(event: any) => setQuery(event.target.value)}
          onKeyDown={(event: any) => {
            if (event.key === 'Escape') onClose();
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((value: any) => Math.min(results.length - 1, value + 1));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((value: any) => Math.max(0, value - 1));
            }
            if (event.altKey && /^[1-9]$/.test(event.key)) {
              event.preventDefault();
              choose(results[Number(event.key) - 1]);
            }
            if (event.key === 'Enter') choose(results[active]);
          }}
        />
        {error && <p className="error">{error}</p>}
        <div className="results" data-testid="search-results">
          {!query.trim() && <div className="empty">输入关键词。支持不完整的词、颠倒的汉字，以及轻微错字。</div>}
          {query.trim() && results.length === 0 && !error && <div className="empty">没有匹配的书签或笔记。</div>}
          {results.map((result: any, index: any) => (
            <button
              key={`${result.kind}-${result.id}`}
              className={`result ${index === active ? 'active' : ''}`}
              data-testid="search-result"
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(result)}
            >
              <span className={`badge ${result.kind}`}>{result.kind === 'note' ? '笔记' : '书签'}</span>
              <span>
                <strong><Highlight text={result.title} query={query} /></strong>
                <div className="muted">
                  <Highlight text={result.snippet || result.url || result.notebookName || result.folderName} query={query} />
                </div>
              </span>
            </button>
          ))}
        </div>
        <footer className="palette-foot"><kbd>Enter</kbd> 打开当前项 <kbd>Alt</kbd>+<kbd>1</kbd>–<kbd>9</kbd> 直接打开 <kbd>Esc</kbd> 关闭 <kbd>Ctrl</kbd>+<kbd>K</kbd> / <kbd>⌘K</kbd></footer>
      </div>
    </div>
  );
}
