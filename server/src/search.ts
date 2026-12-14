/**
 * Fuzzy matcher for bookmarks and notes.
 * Scores titles, URLs, descriptions, tags, folder names, and note text.
 * Chinese and Latin queries share one path: substring, in-order subsequence,
 * out-of-order coverage, token typos, and a short edit-distance window.
 */

const CJK = /[\u3400-\u9fff\uF900-\uFAFF]/;

export function normalize(value: any) {
  return String(value ?? '').normalize('NFKC').toLowerCase().trim();
}

export function compact(value: any) {
  return normalize(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

function isCjk(ch: any) {
  return CJK.test(ch);
}

function damerau(a: any, b: any, maxDist: any) {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i += 1) dp[i][0] = i;
  for (let j = 0; j <= m; j += 1) dp[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    let rowMin = Infinity;
    for (let j = 1; j <= m; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[n][m];
}

function subsequenceScore(query: any, text: any) {
  if (query.length < 2 || text.length < 2) return 0;
  let from = 0;
  let gaps = 0;
  let last = -1;
  for (const ch of query) {
    const found = text.indexOf(ch, from);
    if (found < 0) return 0;
    if (last >= 0) gaps += found - last - 1;
    last = found;
    from = found + 1;
  }
  if (gaps > Math.max(3, query.length)) return 0;
  const density = query.length / (query.length + gaps);
  return 0.56 + 0.32 * density;
}

function smallestWindow(query: any, text: any) {
  if (query.length < 2 || text.length < 2) return Infinity;
  const need = new Map();
  for (const ch of query) need.set(ch, (need.get(ch) || 0) + 1);
  const have = new Map();
  let formed = 0;
  let best = Infinity;
  let left = 0;
  for (let right = 0; right < text.length; right += 1) {
    const ch = text[right];
    if (need.has(ch)) {
      have.set(ch, (have.get(ch) || 0) + 1);
      if (have.get(ch) === need.get(ch)) formed += 1;
    }
    while (formed === need.size && left <= right) {
      best = Math.min(best, right - left + 1);
      const leftChar = text[left];
      left += 1;
      if (need.has(leftChar)) {
        have.set(leftChar, have.get(leftChar) - 1);
        if (have.get(leftChar) < need.get(leftChar)) formed -= 1;
      }
    }
  }
  return best;
}

function coverScore(query: any) {
  return function score(text: any) {
    const window = smallestWindow(query, text);
    if (!Number.isFinite(window)) return 0;
    if (window === query.length) return 0.8;
    if (window <= query.length * 2) return 0.5 + 0.22 * (query.length / window);
    if (window <= query.length * 3) return 0.46 * (query.length / window) + 0.12;
    return 0;
  };
}

function latinTokens(value: any) {
  return normalize(value).match(/[a-z0-9]+/g) || [];
}

function tokenSimilarity(a: any, b: any) {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) {
    const ratio = Math.min(a.length, b.length) / maxLen;
    if (ratio >= 0.6) return 0.86;
  }
  const allowed = maxLen <= 4 ? 1 : 2;
  const dist = damerau(a, b, allowed);
  if (dist > allowed) return 0;
  return 1 - dist / maxLen;
}

function tokenScore(query: any, text: any) {
  const qTokens = latinTokens(query);
  const tTokens = latinTokens(text);
  if (!qTokens.length || !tTokens.length) return 0;
  const used = new Set();
  let sum = 0;
  let inOrder = true;
  let last = -1;
  for (const token of qTokens) {
    let bestIndex = -1;
    let best = 0;
    for (let i = 0; i < tTokens.length; i += 1) {
      if (used.has(i)) continue;
      const sim = tokenSimilarity(token, tTokens[i]);
      if (sim > best) {
        best = sim;
        bestIndex = i;
      }
    }
    if (best < 0.72 || bestIndex < 0) return 0;
    used.add(bestIndex);
    sum += best;
    if (bestIndex < last) inOrder = false;
    last = bestIndex;
  }
  const avg = sum / qTokens.length;
  if (qTokens.length === 1) {
    if (avg > 0.99) return 0.9;
    return 0.58 + 0.32 * avg;
  }
  return (inOrder ? 0.86 : 0.76) * avg;
}

function windowEditScore(query: any, text: any) {
  if (query.length < 2 || query.length > 12) return 0;
  const maxDist = query.length <= 4 ? 1 : 2;
  const hay = text.length > 4000 ? text.slice(0, 4000) : text;
  const alphabet = new Set(query);
  const widths = [query.length];
  if (query.length > 2) widths.push(query.length - 1, query.length + 1);
  let best = maxDist + 1;
  for (let i = 0; i < hay.length; i += 1) {
    const here = alphabet.has(hay[i]);
    const next = i + 1 < hay.length && alphabet.has(hay[i + 1]);
    if (!here && !next) continue;
    for (const width of widths) {
      if (width <= 0 || i + width > hay.length) continue;
      const dist = damerau(query, hay.slice(i, i + width), Math.min(maxDist, best - 1));
      if (dist < best) best = dist;
      if (best === 0) return 0.9;
    }
  }
  if (best > maxDist) return 0;
  return 0.62 + 0.26 * (1 - best / query.length);
}

export function scoreText(query: any, text: any) {
  const rawQuery = normalize(query);
  const rawText = normalize(text);
  if (!rawQuery || !rawText) return 0;
  if (rawText.includes(rawQuery)) {
    const at = rawText.indexOf(rawQuery);
    const boundary = at === 0 || /[^\p{L}\p{N}]/u.test(rawText[at - 1] || '');
    return Math.min(1, 0.9 + (boundary ? 0.05 : 0) + Math.min(0.05, rawQuery.length / rawText.length));
  }

  const q = compact(rawQuery);
  const t = compact(rawText);
  if (!q || !t) return 0;
  if (q.length === 1) return t.includes(q) ? 0.72 : 0;
  if (t.includes(q)) return 0.9;

  let best = 0;
  const sub = subsequenceScore(q, t);
  if (sub > best) best = sub;

  const cjkQuery = [...q].filter(isCjk).join('');
  if (cjkQuery.length >= 2) {
    const cjkText = [...t].filter(isCjk).join('');
    const covered = coverScore(cjkQuery)(cjkText);
    if (covered > best) best = covered;
    const edited = windowEditScore(cjkQuery, cjkText);
    if (edited > best) best = edited;
  }

  const tokens = tokenScore(rawQuery, rawText);
  if (tokens > best) best = tokens;

  if (!cjkQuery && q.length <= 12) {
    const edited = windowEditScore(q, t);
    if (edited > best) best = edited;
  }
  return best;
}

const FIELDS: Array<[string, (doc: any) => any, number]> = [
  ['title', (doc: any) => doc.title, 1],
  ['tags', (doc: any) => (doc.tags || []).join(' '), 0.97],
  ['url', (doc: any) => doc.url, 0.86],
  ['folderName', (doc: any) => doc.folderName, 0.78],
  ['notebookName', (doc: any) => doc.notebookName, 0.78],
  ['description', (doc: any) => doc.description, 0.74],
  ['note', (doc: any) => doc.note, 0.82],
  ['content', (doc: any) => doc.content, 0.8],
];

export function makeSnippet(query: any, text: any, radius: any = 42) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const foldedQuery = normalize(query);
  const folded = normalize(raw);
  let index = foldedQuery ? folded.indexOf(foldedQuery) : 0;
  if (index < 0) {
    const chars = [...compact(foldedQuery)];
    index = chars.length ? folded.indexOf(chars[0]) : 0;
  }
  if (index < 0 || folded.length !== raw.length) index = 0;
  const start = Math.max(0, index - 14);
  const end = Math.min(raw.length, Math.max(index + foldedQuery.length, index + 1) + radius);
  let slice = raw.slice(start, end).trim();
  if (start > 0) slice = `…${slice}`;
  if (end < raw.length) slice = `${slice}…`;
  return slice;
}

export function scoreDocument(query: any, doc: any) {
  let best = 0;
  let field = '';
  let source = '';
  for (const [name, read, weight] of FIELDS) {
    const text = read(doc) || '';
    if (!String(text).trim()) continue;
    const score = scoreText(query, text) * weight;
    if (score > best) {
      best = score;
      field = name;
      source = String(text);
    }
  }
  return { score: best, field, snippet: makeSnippet(query, source) };
}

export function searchDocuments(query: any, docs: any, limit: any = 40) {
  const q = normalize(query);
  if (!q) return [];
  const hits: any[] = [];
  for (const doc of docs) {
    const ranked = scoreDocument(q, doc);
    if (ranked.score < 0.55) continue;
    hits.push({
      kind: doc.kind,
      id: doc.id,
      title: doc.title || '',
      url: doc.url || '',
      snippet: ranked.snippet,
      score: Math.round(ranked.score * 1000) / 1000,
      matchedField: ranked.field,
      folderName: doc.folderName || '',
      notebookName: doc.notebookName || '',
      tags: doc.tags || [],
    });
  }
  hits.sort((a: any, b: any) => b.score - a.score || a.title.localeCompare(b.title, 'zh'));
  return hits.slice(0, limit);
}
