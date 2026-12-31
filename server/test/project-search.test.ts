import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { replaceInProject, searchProject } from '../src/projects/project-search.js';
import { buildSearchTree, searchHighlightParts } from '../../client/src/lib/project-search-tree.js';

async function fixture(t: TestContext) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'agy-search-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const realFolder = await realpath(folder);
  const root = path.join(realFolder, 'project');
  await mkdir(root);
  return { root, folder: realFolder };
}

test('searches nested relative file paths literally and without case sensitivity', async t => {
  const { root } = await fixture(t);
  await mkdir(path.join(root, 'Source+Tools'));
  await writeFile(path.join(root, 'Source+Tools', 'Entry.ts'), '');
  await writeFile(path.join(root, 'Entry.ts'), '');
  const response = await searchProject(root, { query: '+tools/entry', mode: 'files', showHidden: false });
  assert.deepEqual(response, { results: [{ path: 'Source+Tools/Entry.ts' }], limited: false, incomplete: false });
});

test('returns matching empty folders and keeps file paths inside the filtered tree', async t => {
  const { root } = await fixture(t);
  await mkdir(path.join(root, 'src', 'ui-empty'), { recursive: true });
  await mkdir(path.join(root, 'src', 'ui'), { recursive: true });
  await writeFile(path.join(root, 'src', 'ui', 'Panel.tsx'), '');
  await mkdir(path.join(root, 'unrelated'));
  const data = await searchProject(root, { query: 'ui', mode: 'files', showHidden: false });
  assert.ok(data.results.some(result => 'isDir' in result && result.isDir && result.path === 'src/ui-empty'));
  const tree = buildSearchTree(data.results);
  assert.deepEqual(tree.children.get('')?.map(node => node.name), ['src']);
  assert.deepEqual(tree.children.get('src')?.map(node => [node.name, node.isDir]), [['ui', true], ['ui-empty', true]]);
  assert.deepEqual(tree.children.get('src/ui')?.map(node => node.name), ['Panel.tsx']);
  assert.equal(tree.matchedPaths.has('src'), false);
});

test('groups text results by file and highlights literal matches across path segments', () => {
  const matches = [
    { path: 'src/Entry.ts', line: 4, column: 3, length: 3, preview: 'A.B' },
    { path: 'src/Entry.ts', line: 1, column: 1, length: 3, preview: 'a.b' },
  ];
  const tree = buildSearchTree(matches);
  assert.equal(tree.children.get('src')?.length, 1);
  assert.deepEqual(tree.matches.get('src/Entry.ts')?.map(match => match.line), [1, 4]);
  assert.deepEqual(searchHighlightParts('src/Entry.ts', 'SRC/en', 4), [
    { text: 'En', match: true }, { text: 'try.ts', match: false },
  ]);
  assert.deepEqual(searchHighlightParts('aXb A.B', 'a.b'), [
    { text: 'aXb ', match: false }, { text: 'A.B', match: true },
  ]);
});

test('text search returns line, UTF-16 column, and preview and ignores binary data', async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, 'note.txt'), 'aXb\r\n😀 A.B\ranother a.b');
  await writeFile(path.join(root, 'binary'), Buffer.from('\0a.b'));
  await writeFile(path.join(root, 'invalid-utf8'), Buffer.from([0xff, 0x61, 0x2e, 0x62]));
  const response = await searchProject(root, { query: 'a.b', mode: 'text', showHidden: false });
  assert.deepEqual(response.results, [
    { path: 'note.txt', line: 2, column: 4, length: 3, preview: '😀 A.B' },
    { path: 'note.txt', line: 3, column: 9, length: 3, preview: 'another a.b' },
  ]);
});

test('respects hidden-file visibility without following symlinks or scanning dependencies', async t => {
  const { root, folder } = await fixture(t);
  await mkdir(path.join(root, 'node_modules'));
  await writeFile(path.join(root, 'node_modules', 'ignored.txt'), 'match');
  await writeFile(path.join(root, '.hidden'), 'match');
  await writeFile(path.join(root, '.env.example'), 'match');
  const outside = path.join(folder, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'outside.txt'), 'match');
  await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const options = { query: 'match', mode: 'text' } as const;
  assert.deepEqual((await searchProject(root, { ...options, showHidden: false })).results.map(r => r.path), ['.env.example']);
  assert.deepEqual((await searchProject(root, { ...options, showHidden: true })).results.map(r => r.path), ['.env.example', '.hidden']);
});

test('bounds results and respects cancellation', async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, 'matches.txt'), 'match\n'.repeat(300));
  const options = { query: 'match', mode: 'text', showHidden: false } as const;
  const response = await searchProject(root, options);
  assert.equal(response.results.length, 200);
  assert.equal(response.limited, true);
  await assert.rejects(searchProject(root, { ...options, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('replaces literal, whole-word, case-sensitive, and regex matches cleanly', async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, 'a.txt'), 'foo foobar Foo $1');
  await writeFile(path.join(root, 'b.txt'), 'foo=123\nbar=456\n');

  // Single-file whole-word case-sensitive literal replace (also treats $& literally)
  const res1 = await replaceInProject(root, {
    query: 'foo',
    replacement: '$&baz',
    showHidden: false,
    caseSensitive: true,
    wholeWord: true,
    useRegex: false,
    filePaths: ['a.txt'],
  });
  assert.equal(res1.replacedCount, 1);
  assert.equal(res1.filesChanged, 1);
  assert.deepEqual(res1.updatedFiles, ['a.txt']);
  assert.equal(await readFile(path.join(root, 'a.txt'), 'utf-8'), '$&baz foobar Foo $1');
  assert.equal(await readFile(path.join(root, 'b.txt'), 'utf-8'), 'foo=123\nbar=456\n');

  // Project-wide regex replace with capture groups and ^ anchor
  const res2 = await replaceInProject(root, {
    query: '^(foo)=(\\d+)$',
    replacement: '$1:$2',
    showHidden: false,
    useRegex: true,
    include: 'b.txt',
  });
  assert.equal(res2.replacedCount, 1);
  assert.equal(res2.filesChanged, 1);
  assert.equal(await readFile(path.join(root, 'b.txt'), 'utf-8'), 'foo:123\nbar=456\n');
});
