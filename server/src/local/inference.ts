import http from 'node:http';
import path from 'node:path';

const MAX_PROMPT_BYTES = 4600;
const MAX_RESPONSE_BYTES = 128 * 1024;
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export class LocalInferenceError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export function isLocalInferenceConfigured(): boolean {
  return Boolean(process.env.LOCAL_INFERENCE_SOCKET?.trim());
}

interface LocalModel { id: string; name: string }

function requestLocal(endpoint: string, body?: object, signal?: AbortSignal): Promise<unknown> {
  const socketPath = process.env.LOCAL_INFERENCE_SOCKET?.trim();
  if (!socketPath || !path.isAbsolute(socketPath)) {
    return Promise.reject(new LocalInferenceError('Local inference socket is not configured.', 503));
  }
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, path: endpoint, method: data === undefined ? 'GET' : 'POST', signal,
      agent: false,
      headers: data === undefined ? undefined : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        const status = res.statusCode;
        reject(new LocalInferenceError(
          status === 404 ? 'The local model is no longer installed.' :
          status === 429 ? 'The local model is busy. Try again after the current turn.' :
          status === 504 ? 'Local inference timed out.' : 'The local inference service could not complete the request.',
          status === 404 || status === 429 || status === 504 ? status : 503,
        ));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) {
          reject(new LocalInferenceError('Local inference returned too much data.', 502));
          req.destroy();
        } else chunks.push(chunk);
      });
      res.on('error', () => reject(new LocalInferenceError('Local inference connection closed.', 503)));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new LocalInferenceError('Invalid local inference response.', 502)); }
      });
    });
    const timer = setTimeout(() => {
      reject(new LocalInferenceError('Local inference timed out.', 504));
      req.destroy();
    }, data === undefined ? 3000 : 125000);
    timer.unref();
    req.on('close', () => clearTimeout(timer));
    req.on('error', () => reject(new LocalInferenceError(signal?.aborted ? 'Local inference cancelled.' : 'Local inference service is unavailable.', signal?.aborted ? 409 : 503)));
    req.end(data);
  });
}

export async function listLocalModels(): Promise<LocalModel[]> {
  if (!isLocalInferenceConfigured()) return [];
  const data = await requestLocal('/models') as { models?: unknown } | null;
  if (!Array.isArray(data?.models) || data.models.length > 100) throw new LocalInferenceError('Invalid local model catalog.', 502);
  return data.models.flatMap((entry): LocalModel[] => {
    if (!entry || typeof entry.id !== 'string' || !MODEL_ID.test(entry.id) || typeof entry.name !== 'string' || entry.name.length > 128) return [];
    return [{ id: entry.id, name: entry.name }];
  });
}

export async function generateLocalText(modelId: string, prompt: string, options?: { maxTokens?: number; signal?: AbortSignal }): Promise<string> {
  if (!MODEL_ID.test(modelId)) throw new LocalInferenceError('Invalid local model.', 400);
  if (!prompt.trim() || prompt.includes('\0') || Buffer.byteLength(prompt, 'utf8') > MAX_PROMPT_BYTES) throw new LocalInferenceError('The local model needs text between 1 and 4,600 UTF-8 bytes.', 400);
  const maxTokens = Math.min(512, Math.max(1, Math.floor(options?.maxTokens ?? 384)));
  const data = await requestLocal('/generate', { modelId, prompt, maxTokens }, options?.signal) as { text?: unknown } | null;
  if (typeof data?.text !== 'string' || !data.text.trim()) throw new LocalInferenceError('The local model returned no text.', 502);
  return data.text.trim();
}
