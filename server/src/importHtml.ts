/**
 * Netscape Bookmark File parser.
 * Browsers export this HTML shape; we only read folders, links, descriptions, and tags.
 */

const SPECIAL_NAMES = new Map([
  ['书签栏', 'toolbar'],
  ['收藏夹栏', 'toolbar'],
  ['bookmarks bar', 'toolbar'],
  ['bookmarks toolbar', 'toolbar'],
  ['bookmark bar', 'toolbar'],
  ['其他书签', 'other'],
  ['other bookmarks', 'other'],
  ['移动书签', 'mobile'],
  ['mobile bookmarks', 'mobile'],
]);

function decodeEntities(value: any) {
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full: any, ent: any) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X'
        ? Number.parseInt(ent.slice(2), 16)
        : Number.parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code)) return full;
      try {
        return String.fromCodePoint(code);
      } catch {
        return full;
      }
    }
    const named: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    };
    return named[ent.toLowerCase()] ?? full;
  });
}

function parseAttributes(source: any) {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"|([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*'([^']*)'/g;
  let match = re.exec(source);
  while (match) {
    const key = (match[1] || match[3]).toLowerCase();
    attrs[key] = decodeEntities(match[2] ?? match[4] ?? '');
    match = re.exec(source);
  }
  return attrs;
}

function tokenize(html: any) {
  const tokens: any[] = [];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i] === '<') {
      let j = i + 1;
      let quote = '';
      while (j < html.length) {
        const ch = html[j];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
        j += 1;
      }
      const raw = html.slice(i, Math.min(j + 1, html.length));
      const tagMatch = /^<\s*(\/?)\s*([A-Za-z!][A-Za-z0-9!]*)\b([^>]*)>$/.exec(raw);
      if (tagMatch) {
        tokens.push({
          type: 'tag',
          closing: tagMatch[1] === '/',
          name: tagMatch[2].toLowerCase(),
          attrs: parseAttributes(tagMatch[3] || ''),
        });
      }
      i = Math.min(j + 1, html.length);
      continue;
    }
    const next = html.indexOf('<', i);
    const end = next < 0 ? html.length : next;
    tokens.push({ type: 'text', value: html.slice(i, end) });
    i = end;
  }
  return tokens;
}

function specialFrom(name: any, attrs: any, atRoot: any) {
  if (!atRoot) return null;
  const flag = String(attrs.personal_toolbar_folder || '').toLowerCase();
  if (flag === 'true' || flag === '1') return 'toolbar';
  const key = name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return SPECIAL_NAMES.get(key) || null;
}

export function parseBookmarkHtml(html: any) {
  const tokens = tokenize(String(html || ''));
  const root: any = { type: 'folder', name: '', special: null, children: [] as any[] };
  const stack = [root];
  let open = '';
  let openAttrs: Record<string, string> = {};
  let buffer = '';
  let lastBookmark: any = null;

  function parent() {
    return stack[stack.length - 1];
  }

  function finishOpen() {
    const text = decodeEntities(buffer).replace(/\s+/g, ' ').trim();
    buffer = '';
    const folderParent = parent();
    if (open === 'h3') {
      const name = text || '未命名文件夹';
      const folder = {
        type: 'folder',
        name: name.slice(0, 200),
        special: specialFrom(name, openAttrs, stack.length === 1),
        children: [] as any[],
      };
      folderParent.children.push(folder);
      folderParent.pendingFolder = folder;
      lastBookmark = null;
    } else if (open === 'a') {
      const href = (openAttrs.href || '').trim();
      if (href) {
        const tags = String(openAttrs.tags || '')
          .split(',')
          .map((tag: any) => tag.trim())
          .filter(Boolean)
          .slice(0, 20);
        const bookmark = {
          type: 'bookmark',
          title: (text || href).slice(0, 500),
          url: href.slice(0, 4000),
          description: '',
          tags,
        };
        folderParent.children.push(bookmark);
        lastBookmark = bookmark;
      }
    } else if (open === 'dd' && lastBookmark && text) {
      lastBookmark.description = text.slice(0, 4000);
    }
    open = '';
  }

  for (const token of tokens) {
    if (token.type === 'text') {
      if (open) buffer += token.value;
      continue;
    }
    if (open === 'dd') finishOpen();
    if (!token.closing && (token.name === 'h3' || token.name === 'a' || token.name === 'dd')) {
      open = token.name;
      openAttrs = token.attrs;
      buffer = '';
      continue;
    }
    if (token.closing && token.name === open) {
      finishOpen();
      continue;
    }
    if (!token.closing && token.name === 'dl') {
      const current = parent();
      if (current.pendingFolder) {
        const next = current.pendingFolder;
        delete current.pendingFolder;
        stack.push(next);
      }
      continue;
    }
    if (token.closing && token.name === 'dl' && stack.length > 1) {
      stack.pop();
      lastBookmark = null;
    }
  }
  return root;
}

export function countImported(root: any) {
  let folders = 0;
  let bookmarks = 0;
  const walk = (node: any) => {
    for (const child of node.children || []) {
      if (child.type === 'folder') {
        if (!child.special) folders += 1;
        walk(child);
      } else bookmarks += 1;
    }
  };
  walk(root);
  return { folders, bookmarks };
}
