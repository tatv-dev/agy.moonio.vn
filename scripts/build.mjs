import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2] ?? 'swc';
if (!['swc', 'fast', 'client', 'server', 'typecheck'].includes(mode)) throw new Error('Unknown build mode');
const workspaces = ['client', 'server'].filter(name => !['client', 'server'].includes(mode) || mode === name);
const started = performance.now();
const seconds = start => `${((performance.now() - start) / 1000).toFixed(2)}s`;

async function run(cwd, label, args) {
  const start = performance.now();
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`${label} failed (${code})`)));
  });
  console.log(`[build] ${label}: ${seconds(start)}`);
}

const jobs = [];
const outputs = [];
try {
  for (const name of workspaces) {
    const cwd = path.join(root, name);
    const require = createRequire(path.join(cwd, 'package.json'));
    if (mode !== 'fast') {
      const tsc = require.resolve('typescript/bin/tsc');
      jobs.push(() => run(cwd, `${name} typecheck`, [tsc, '--noEmit', '--incremental', '--tsBuildInfoFile', '.cache/check.tsbuildinfo']));
    }
    if (mode === 'typecheck') continue;
    await mkdir(path.join(cwd, '.cache'), { recursive: true });
    const stage = await mkdtemp(path.join(cwd, '.cache', 'build-'));
    outputs.push({ stage, dist: path.join(cwd, 'dist') });
    const args = name === 'client'
      ? [path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build', '--outDir', stage]
      : ['scripts/build-swc.mjs', stage];
    jobs.push(() => run(cwd, name === 'client' ? 'Vite' : 'SWC', args));
  }
  const results = await Promise.allSettled(jobs.map(job => job()));
  const errors = results.filter(result => result.status === 'rejected');
  if (errors.length) throw new AggregateError(errors.map(result => result.reason), 'Build failed');
  for (const { stage, dist } of outputs) {
    await rm(dist, { recursive: true, force: true });
    await rename(stage, dist);
  }
  console.log(`[build] ${mode} total: ${seconds(started)}`);
} finally {
  await Promise.all(outputs.map(({ stage }) => rm(stage, { recursive: true, force: true })));
}
