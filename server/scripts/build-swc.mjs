import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformFile } from '@swc/core';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'src');
const output = path.join(root, 'dist');

async function compile(from, to) {
  await mkdir(to, { recursive: true });
  let count = 0;
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const input = path.join(from, entry.name);
    if (entry.isDirectory()) {
      count += await compile(input, path.join(to, entry.name));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      const { code } = await transformFile(input, { configFile: path.join(root, '.swcrc') });
      await writeFile(path.join(to, entry.name.slice(0, -3) + '.js'), code);
      count++;
    }
  }
  return count;
}

// Only remove the generated workspace output, never a caller-supplied path.
await rm(output, { recursive: true, force: true });
const count = await compile(source, output);
console.log(`SWC compiled ${count} TypeScript files to server/dist.`);
