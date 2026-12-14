import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBookmarkHtml } from '../src/importHtml.ts';

const SAMPLE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>
    <DL><p>
        <DT><A HREF="https://example.com/docs?q=a&amp;b=1" ADD_DATE="1700000001" TAGS="文档,前端">示例 &amp; 文档</A>
        <DD>这是描述
        <DT><H3>子目录</H3>
        <DL><p>
            <DT><A HREF="https://example.com/a">A</A>
        </DL><p>
    </DL><p>
    <DT><H3>其他书签</H3>
    <DL><p>
        <DT><A HREF="https://example.com/other">其他</A>
    </DL><p>
</DL><p>`;

test('parses Netscape folders, order, tags, and descriptions', () => {
  const root = parseBookmarkHtml(SAMPLE);
  assert.equal(root.children.length, 2);
  const toolbar = root.children[0];
  assert.equal(toolbar.special, 'toolbar');
  assert.equal(toolbar.children[0].type, 'bookmark');
  assert.equal(toolbar.children[0].title, '示例 & 文档');
  assert.equal(toolbar.children[0].url, 'https://example.com/docs?q=a&b=1');
  assert.deepEqual(toolbar.children[0].tags, ['文档', '前端']);
  assert.equal(toolbar.children[0].description, '这是描述');
  assert.equal(toolbar.children[1].name, '子目录');
  assert.equal(toolbar.children[1].children[0].url, 'https://example.com/a');
  assert.equal(root.children[1].special, 'other');
});
