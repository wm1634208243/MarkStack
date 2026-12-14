import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreText, searchDocuments } from '../src/search.ts';

test('substring and partial Chinese matches rank high', () => {
  assert.ok(scoreText('书签', '我的书签收藏') >= 0.9);
  assert.ok(scoreText('中文', '中文文档') >= 0.9);
  assert.ok(scoreText('文档', 'https://example.com/docs') < 0.55 || scoreText('文档', '项目文档') >= 0.9);
});

test('Chinese queries tolerate a swapped pair and a one-character typo', () => {
  assert.ok(scoreText('签书', '书签') >= 0.55, 'out of order');
  assert.ok(scoreText('书千', '书签管理') >= 0.55, 'typo');
  assert.ok(scoreText('资设', '设计资料收藏') >= 0.55);
});

test('Latin queries tolerate typos and out-of-order words', () => {
  assert.ok(scoreText('recat', 'React 文档') >= 0.55);
  assert.ok(scoreText('router react', 'React Router 中文文档') >= 0.55);
  assert.ok(scoreText('docs react', 'React docs') >= 0.55);
});

test('unrelated text does not match', () => {
  assert.ok(scoreText('zzzz', 'React 文档') < 0.55);
  assert.ok(scoreText('天气', '书签管理') < 0.55);
  assert.ok(scoreText('苹果', '书签') < 0.55);
  assert.ok(scoreText('xyzq', '今天学习 React') < 0.55);
});

test('search returns bookmarks and notes together', () => {
  const docs = [
    {
      kind: 'bookmark',
      id: 'b1',
      title: '设计资料收藏',
      url: 'https://example.com/design',
      description: '每周阅读',
      note: '',
      tags: ['设计'],
      folderName: '书签栏',
      content: '',
    },
    {
      kind: 'note',
      id: 'n1',
      title: '设计资料笔记',
      content: '和书签一起检索这些设计资料',
      notebookName: '收件箱',
      tags: [],
      url: '',
    },
    {
      kind: 'bookmark',
      id: 'b2',
      title: '天气预报',
      url: 'https://example.com/weather',
      description: '',
      note: '',
      tags: [],
      folderName: '其他书签',
      content: '',
    },
  ];
  const hits = searchDocuments('资设', docs);
  const kinds = new Set(hits.map((hit: any) => hit.kind));
  assert.equal(kinds.has('bookmark'), true);
  assert.equal(kinds.has('note'), true);
  assert.equal(hits.some((hit: any) => hit.id === 'b2'), false);
  assert.equal(hits[0].kind === 'bookmark' || hits[0].kind === 'note', true);
});

test('tags and attached notes are searchable', () => {
  const docs = [{
    kind: 'bookmark',
    id: 'b',
    title: '某篇文章',
    url: 'https://example.com/a',
    description: '',
    note: '稍后写一篇读后感',
    tags: ['前端'],
    folderName: '开发',
    content: '',
  }];
  assert.equal(searchDocuments('前端', docs)[0].id, 'b');
  assert.equal(searchDocuments('读后感', docs)[0].kind, 'bookmark');
});
