import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownPreview } from '../client/src/components/MarkdownPreview.tsx';

test('file preview renders GitHub tables, checklist, strikethrough and code', () => {
  const source = [
    '# Heading', '', '| Item | Count |', '| --- | ---: |', '| Test | 3 |', '',
    '- [x] Done', '- [ ] Pending', '', '~~old~~ and `inline`', '',
    '```js', 'const a = 1;', '```',
  ].join('\n');
  const html = renderToStaticMarkup(createElement(MarkdownPreview, null, source));
  assert.match(html, /<h1>Heading<\/h1>/);
  assert.match(html, /class="markdown-preview-table"[^>]*><table>/);
  assert.match(html, /<th style="text-align:right">Count<\/th>/);
  assert.match(html, /type="checkbox"[^>]*checked/);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
  assert.match(html, /<del>old<\/del> and <code>inline<\/code>/);
  assert.match(html, /<pre><code class="language-js">const a = 1;/);
});

test('file preview skips raw HTML and preserves caller link components', () => {
  const html = renderToStaticMarkup(createElement(MarkdownPreview, {
    components: { a: ({ href, children }) => createElement('a', { href, rel: 'noreferrer' }, children) },
    children: '[Docs](https://example.com)\n\n<div>Raw HTML</div>',
  }));
  assert.match(html, /<a href="https:\/\/example\.com" rel="noreferrer">Docs<\/a>/);
  assert.doesNotMatch(html, /Raw HTML/);
});
