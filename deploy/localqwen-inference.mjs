import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';

const MODEL_DIR = process.env.LOCALQWEN_MODEL_DIR || '/opt/localqwen';
const BINARY = process.env.LOCALQWEN_BINARY || '/opt/localqwen/asm-llm';
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const MAX_REQUEST = 32 * 1024;
let busy = false;

async function catalog() {
  await fs.access(BINARY, fs.constants.X_OK);
  const files = await fs.readdir(MODEL_DIR, { withFileTypes: true });
  return files.flatMap((file) => {
    const id = file.name.endsWith('.asmbin') ? file.name.slice(0, -7) : '';
    return file.isFile() && MODEL_ID.test(id) ? [{ id, name: id === 'qwen3-0.6b-q8_0' ? 'Qwen3 0.6B (Q8_0)' : id }] : [];
  }).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 100);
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
      try { send(res, 200, { models: await catalog() }); }
      catch { send(res, 503, { error: 'Local runtime or model directory is unavailable.' }); }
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
      if (!(await catalog()).some((model) => model.id === modelId)) {
        busy = false;
        send(res, 404, { error: 'Model not found.' }); return;
      }
      if (res.destroyed) { busy = false; return; }
      const child = execFile(BINARY, ['-m', path.join(MODEL_DIR, `${modelId}.asmbin`), '--pretok', '-p', prompt, '-n', String(maxTokens), '-t', '2'], {
        cwd: MODEL_DIR, timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 96 * 1024,
      }, (err, stdout) => {
        busy = false;
        if (err) {
          send(res, err.killed ? 504 : 503, { error: 'Local model execution failed.' }); return;
        }
        send(res, 200, { text: stdout.trim() });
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
