import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';

const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const MAX_REQUEST = 32 * 1024;
const FRIENDLY_NAMES = {
  'Qwen3-1.7B-Q4_K_M': 'Qwen3 1.7B (Q4_K_M)',
  'Qwen3-1.7B-Q8_0': 'Qwen3 1.7B (Q8_0)',
  'Qwen3-4B-Instruct-2507-Q4_K_M': 'Qwen3 4B Instruct (Q4_K_M)',
  'qwen3-0.6b-q8_0': 'Qwen3 0.6B (Q8_0)',
};
let busy = false;

function configuredRuntimes() {
  return [
    {
      kind: 'llama',
      dir: process.env.LLAMA_MODEL_DIR || '/opt/llama.cpp/models',
      binary: process.env.LLAMA_BINARY || '/opt/llama.cpp/bin/llama-completion',
      ext: '.gguf',
    },
    {
      kind: 'asm',
      dir: process.env.LOCALQWEN_MODEL_DIR || '/opt/localqwen',
      binary: process.env.LOCALQWEN_BINARY || '/opt/localqwen/asm-llm',
      ext: '.asmbin',
    },
  ];
}

async function scanRuntime(runtime) {
  await fs.access(runtime.binary, fs.constants.X_OK);
  const files = await fs.readdir(runtime.dir, { withFileTypes: true });
  return files.flatMap((file) => {
    const id = file.name.endsWith(runtime.ext) ? file.name.slice(0, -runtime.ext.length) : '';
    if (!file.isFile() || !MODEL_ID.test(id)) return [];
    return [{
      id,
      name: FRIENDLY_NAMES[id] ?? id,
      runtime: runtime.kind,
      binary: runtime.binary,
      dir: runtime.dir,
      filePath: path.join(runtime.dir, file.name),
    }];
  }).sort((a, b) => a.id.localeCompare(b.id));
}

async function catalogEntries() {
  const results = await Promise.allSettled(configuredRuntimes().map(scanRuntime));
  const available = results.filter((entry) => entry.status === 'fulfilled');
  if (!available.length) throw new Error('No local runtime or model directory is available.');
  const seen = new Set();
  const models = [];
  for (const entry of available) {
    for (const model of entry.value) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      models.push(model);
      if (models.length >= 100) return models;
    }
  }
  return models;
}

function cleanOutput(stdout) {
  return stdout.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '').trim();
}

function send(res, status, data) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const size = Number(req.headers['content-length']);
    if (!Number.isInteger(size) || size < 1 || size > MAX_REQUEST || req.headers['content-type'] !== 'application/json') {
      req.resume(); reject(new Error('Invalid request')); return;
    }
    let received = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_REQUEST) req.destroy();
      else chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (error) { reject(error); }
    });
  });
}

export function createInferenceServer() {
  return http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    if (req.method === 'GET' && req.url === '/models') {
      try {
        const models = (await catalogEntries()).map(({ id, name }) => ({ id, name }));
        send(res, 200, { models });
      } catch {
        send(res, 503, { error: 'Local runtime or model directory is unavailable.' });
      }
      return;
    }
    if (req.method !== 'POST' || req.url !== '/generate') {
      send(res, 404, { error: 'Not found.' }); return;
    }
    let input;
    try { input = await readJson(req); }
    catch { send(res, 400, { error: 'Invalid request.' }); return; }
    const { modelId, prompt, maxTokens } = input ?? {};
    if (typeof modelId !== 'string' || !MODEL_ID.test(modelId) || typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0') || Buffer.byteLength(prompt, 'utf8') > 4600 || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 512) {
      send(res, 400, { error: 'Invalid model, prompt, or token limit.' }); return;
    }
    if (busy) { send(res, 429, { error: 'Local inference is busy.' }); return; }
    busy = true;
    try {
      const model = (await catalogEntries()).find((entry) => entry.id === modelId);
      if (!model) {
        busy = false;
        send(res, 404, { error: 'Model not found.' }); return;
      }
      if (res.destroyed) { busy = false; return; }
      const args = model.runtime === 'llama'
        ? [
            '-m', model.filePath,
            '-ngl', '0',
            '-t', '2',
            '-tb', '2',
            '-c', '2048',
            '-n', String(maxTokens),
            '--jinja',
            '--single-turn',
            '--reasoning-budget', '0',
            '--no-display-prompt',
            '-p', prompt,
          ]
        : ['-m', model.filePath, '--pretok', '-p', prompt, '-n', String(maxTokens), '-t', '2'];
      const child = execFile(model.binary, args, {
        cwd: model.dir, timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024,
      }, (err, stdout) => {
        busy = false;
        if (err) {
          send(res, err.killed ? 504 : 503, { error: 'Local model execution failed.' }); return;
        }
        send(res, 200, { text: cleanOutput(stdout) });
      });
      res.once('close', () => { if (!res.writableFinished) child.kill('SIGKILL'); });
    } catch {
      busy = false;
      send(res, 503, { error: 'Local model unavailable.' });
    }
  });
}

async function assertResourceLimits() {
  const own = (await fs.readFile('/proc/self/cgroup', 'utf8')).split('\n').find((line) => line.startsWith('0::'))?.slice(3);
  if (!own?.startsWith('/')) throw new Error('The local runtime requires cgroup v2.');
  const group = path.join('/sys/fs/cgroup', own);
  const read = (name) => fs.readFile(path.join(group, name), 'utf8').then((value) => value.trim());
  const [cpu, ram, swap] = await Promise.all([read('cpu.max'), read('memory.max'), read('memory.swap.max')]);
  const [quota, period] = cpu.split(/\s+/).map(Number);
  const memory = Number(ram);
  if (!(quota > 0 && period > 0 && quota / period <= 2 && memory > 0 && memory <= 3 * 1024 ** 3 && swap === '0')) {
    throw new Error('Refusing to start without enforced limits of 2 vCPUs, 3 GiB RAM, and zero swap.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.LISTEN_FDS !== '1' || process.env.LISTEN_PID !== String(process.pid)) {
    throw new Error('Start this service via localqwen-inference.socket.');
  }
  await assertResourceLimits();
  createInferenceServer().listen({ fd: 3 });
}
