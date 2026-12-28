import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformFile } from '@swc/core';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'src');
const output = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'dist');
if (process.argv[2]) {
  if (!/^build-[a-zA-Z0-9]+$/.test(path.relative(path.join(root, '.cache'), output))) throw new Error('Invalid staging directory');
} else {
  await rm(output, { recursive: true, force: true });
}
const files = (await readdir(source, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'));
const options = { configFile: path.join(root, '.swcrc') };
let next = 0;
async function worker() {
  while (next < files.length) {
    const entry = files[next++];
    const input = path.join(entry.parentPath ?? entry.path, entry.name);
    const destination = path.join(output, path.relative(source, input).replace(/\.ts$/, '.js'));
    const { code } = await transformFile(input, options);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, code);
  }
}
await Promise.all(Array.from({ length: Math.min(availableParallelism(), 4) }, worker));
console.log(`SWC compiled ${files.length} TypeScript files.`);
