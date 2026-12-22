import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const id = `agy-model-test-${randomUUID()}`;
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-inference-'));
const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${id}` : path.join(folder, 'inference.sock');
process.env.LOCALQWEN_MODEL_DIR = folder;
process.env.LOCALQWEN_BINARY = process.execPath;
const { createInferenceServer } = await import('../deploy/localqwen-inference.mjs');
const { listLocalModels, generateLocalText } = await import('../server/src/local/inference.ts');

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
}
async function close(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

try {
  await test('scans only regular asmbin files and rejects invalid or missing model selections', async () => {
    await fs.writeFile(path.join(folder, 'qwen3-0.6b-q8_0.asmbin'), 'fixture');
    await fs.writeFile(path.join(folder, 'ignored.gguf'), 'fixture');
    await fs.mkdir(path.join(folder, 'fake.asmbin'));
    const server = createInferenceServer();
    await listen(server);
    try {
      delete process.env.LOCAL_INFERENCE_SOCKET;
      assert.deepEqual(await listLocalModels(), []);
      process.env.LOCAL_INFERENCE_SOCKET = socketPath;
      assert.deepEqual(await listLocalModels(), [{ id: 'qwen3-0.6b-q8_0', name: 'Qwen3 0.6B (Q8_0)' }]);
      await assert.rejects(generateLocalText('../outside', 'test'), { statusCode: 400 });
      await assert.rejects(generateLocalText('missing', 'test'), { statusCode: 404 });
      await assert.rejects(generateLocalText('qwen3-0.6b-q8_0', 'á'.repeat(2400)), { statusCode: 400 });
    } finally { await close(server); }
    await assert.rejects(listLocalModels(), { statusCode: 503 });
  });

  await test('discovers GGUF models from llama.cpp directory ahead of asmbin models', async () => {
    const llamaDir = path.join(folder, 'llama-models');
    await fs.mkdir(llamaDir, { recursive: true });
    await fs.writeFile(path.join(llamaDir, 'Qwen3-1.7B-Q4_K_M.gguf'), 'fixture');
    await fs.writeFile(path.join(llamaDir, 'ignored.asmbin'), 'fixture');
    process.env.LLAMA_MODEL_DIR = llamaDir;
    process.env.LLAMA_BINARY = process.execPath;
    const server = createInferenceServer();
    await listen(server);
    try {
      process.env.LOCAL_INFERENCE_SOCKET = socketPath;
      assert.deepEqual(await listLocalModels(), [
        { id: 'Qwen3-1.7B-Q4_K_M', name: 'Qwen3 1.7B (Q4_K_M)' },
        { id: 'qwen3-0.6b-q8_0', name: 'Qwen3 0.6B (Q8_0)' },
      ]);
    } finally {
      delete process.env.LLAMA_MODEL_DIR;
      delete process.env.LLAMA_BINARY;
      await close(server);
    }
  });

  await test('sends data only through the configured socket and reports busy without fallback', async () => {
    let input;
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      input = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(req.url, '/generate');
      if (input.prompt === 'busy') { res.writeHead(429).end(); return; }
      res.end(JSON.stringify({ text: ' Local response. ' }));
    });
    await listen(server);
    try {
      process.env.LOCAL_INFERENCE_SOCKET = socketPath;
      const prompt = 'Quotes: "hello"; ký tự tiếng Việt';
      assert.equal(await generateLocalText('qwen3-0.6b-q8_0', prompt, { maxTokens: 24 }), 'Local response.');
      assert.deepEqual(input, { modelId: 'qwen3-0.6b-q8_0', prompt, maxTokens: 24 });
      await assert.rejects(generateLocalText('qwen3-0.6b-q8_0', 'busy'), { statusCode: 429 });
    } finally { await close(server); }
  });
} finally {
  await fs.rm(folder, { recursive: true, force: true });
}
