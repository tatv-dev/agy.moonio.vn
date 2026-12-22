import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { searchProject } from '../src/projects/project-search.js';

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
