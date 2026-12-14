function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeUrl(raw: string) {
  const value = raw.trim();
  if (/^(https?:\/\/|mailto:)/i.test(value) && !/[\s<>"]/.test(value)) return value;
  return '';
}

function inline(source: string) {
  let text = escapeHtml(source);
  text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_all, alt, href) => {
    const url = safeUrl(href);
    if (!url || url.startsWith('mailto:')) return escapeHtml(alt);
    return `<img src="${escapeHtml(url)}" alt="${alt}" />`;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_all, label, href) => {
    const url = safeUrl(href);
    if (!url) return label;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${label}</a>`;
  });
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return text;
}

function pipeCells(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

function isTable(lines: string[], index: number) {
  if (!/^\|.+\|$/.test(lines[index] || '')) return false;
  const divider = pipeCells(lines[index + 1] || '');
  return divider.length > 0 && divider.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function tableHtml(header: string, divider: string, body: string[]) {
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => inline(cell.trim()));
  const align = divider.trim().replace(/^\||\|$/g, '').split('|').map((cell) => {
    const text = cell.trim();
    if (text.startsWith(':') && text.endsWith(':')) return 'center';
    if (text.endsWith(':')) return 'right';
    return 'left';
  });
  const head = cells(header).map((cell, index) => `<th style="text-align:${align[index] || 'left'}">${cell}</th>`).join('');
  const rows = body.map((line) => `<tr>${cells(line).map((cell, index) => `<td style="text-align:${align[index] || 'left'}">${cell}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

export function renderMarkdown(source: string) {
  const lines = String(source || '').replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let index = 0;
  const listStack: Array<{ type: 'ul' | 'ol'; indent: number }> = [];

  function closeLists(toIndent = -1) {
    while (listStack.length && listStack[listStack.length - 1].indent > toIndent) {
      html += listStack.pop()!.type === 'ul' ? '</ul>' : '</ol>';
    }
  }

  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith('```')) {
      closeLists();
      const buffer: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) {
        buffer.push(lines[index]);
        index += 1;
      }
      html += `<pre><code>${escapeHtml(buffer.join('\n'))}</code></pre>`;
      index += 1;
      continue;
    }
    if (isTable(lines, index)) {
      closeLists();
      const header = lines[index];
      const divider = lines[index + 1];
      index += 2;
      const body: string[] = [];
      while (index < lines.length && /^\|.+\|$/.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      html += tableHtml(header, divider, body);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      closeLists();
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      index += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      closeLists();
      const buffer: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        buffer.push(lines[index].replace(/^>\s?/, ''));
        index += 1;
      }
      html += `<blockquote>${buffer.map((item) => inline(item)).join('<br>')}</blockquote>`;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      closeLists();
      html += '<hr>';
      index += 1;
      continue;
    }
    const list = /^(\s*)(?:([-*])|\d+\.)\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (list && (list[2] || /^\s*\d+\./.test(line))) {
      const indent = list[1].length;
      const type = list[2] ? 'ul' : 'ol';
      closeLists(indent);
      const top = listStack[listStack.length - 1];
      if (!top || top.indent < indent || top.type !== type) {
        html += type === 'ul' ? '<ul>' : '<ol>';
        listStack.push({ type, indent });
      }
      const task = list[3];
      const box = task ? `<input type="checkbox" disabled ${/x/i.test(task) ? 'checked' : ''}/> ` : '';
      html += `<li>${box}${inline(list[4])}</li>`;
      index += 1;
      continue;
    }
    if (!line.trim()) {
      closeLists();
      index += 1;
      continue;
    }
    closeLists();
    html += `<p>${inline(line)}</p>`;
    index += 1;
  }
  closeLists();
  return html;
}
