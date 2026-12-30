import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '../auth/crypto.js';
import { getDb } from '../db/index.js';

export type ExternalApiFormat = 'openai-compatible' | 'anthropic-messages';

export interface ExternalPreset {
  id: string;
  label: string;
  apiFormat: ExternalApiFormat;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
}

export const EXTERNAL_PRESETS: ExternalPreset[] = [
  { id: 'openrouter', label: 'OpenRouter', apiFormat: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'anthropic/claude-sonnet-4', requiresKey: true },
  { id: 'anthropic', label: 'Anthropic (Claude)', apiFormat: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-4-20250514', requiresKey: true },
  { id: 'openai', label: 'OpenAI', apiFormat: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1', requiresKey: true },
  { id: 'flyrouter', label: 'FlyRouter', apiFormat: 'openai-compatible', baseUrl: 'https://api.flyrouter.ai/v1', defaultModel: 'deepseek-v4.1-flash-1214-free', requiresKey: true },
  { id: 'opencode', label: 'OpenCode Zen', apiFormat: 'openai-compatible', baseUrl: 'https://opencode.ai/zen/v1', defaultModel: 'deepseek-v4.1-flash-free', requiresKey: true },
  { id: 'deepseek', label: 'DeepSeek', apiFormat: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-flash', requiresKey: true },
  { id: 'groq', label: 'Groq', apiFormat: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'openai/gpt-oss-120b', requiresKey: true },
  { id: 'together', label: 'Together AI', apiFormat: 'openai-compatible', baseUrl: 'https://api.together.xyz/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', requiresKey: true },
  { id: 'fireworks', label: 'Fireworks AI', apiFormat: 'openai-compatible', baseUrl: 'https://api.fireworks.ai/inference/v1', defaultModel: 'accounts/fireworks/models/deepseek-v3', requiresKey: true },
  { id: 'qwen', label: 'Qwen (DashScope)', apiFormat: 'openai-compatible', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', requiresKey: true },
  { id: 'kimi', label: 'Moonshot (Kimi)', apiFormat: 'openai-compatible', baseUrl: 'https://api.moonshot.ai/v1', defaultModel: 'kimi-k2-0711-preview', requiresKey: true },
  { id: 'zai', label: 'Zhipu (Z.AI)', apiFormat: 'openai-compatible', baseUrl: 'https://api.z.ai/api/paas/v4', defaultModel: 'glm-4.5', requiresKey: true },
  { id: 'ollama', label: 'Ollama (Local)', apiFormat: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen2.5-coder:14b', requiresKey: false },
  { id: 'lmstudio', label: 'LM Studio (Local)', apiFormat: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', defaultModel: 'local-model', requiresKey: false },
  { id: 'custom', label: 'Custom API', apiFormat: 'openai-compatible', baseUrl: '', defaultModel: '', requiresKey: true },
];

export interface ExternalProviderView {
  id: string;
  name: string;
  preset: string;
  apiFormat: ExternalApiFormat;
  baseUrl: string;
  models: string[];
  enabled: boolean;
  hasApiKey: boolean;
  maskedKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalProviderSecret extends ExternalProviderView {
  apiKey: string;
}

export interface ExternalCatalogModel {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  modelId: string;
  apiFormat: ExternalApiFormat;
}

type ProviderRow = {
  id: string;
  name: string;
  preset: string;
  api_format: ExternalApiFormat;
  base_url: string;
  api_key_enc: string;
  models_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
};

function encryptApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return '';
  return JSON.stringify(encryptSecret(trimmed));
}

function decryptApiKey(stored: string): string {
  if (!stored) return '';
  try {
    const parsed = JSON.parse(stored) as { ciphertext: string; iv: string; authTag: string };
    return decryptSecret(parsed.ciphertext, parsed.iv, parsed.authTag);
  } catch {
    return '';
  }
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Enter a valid provider URL.');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname.toLowerCase());
  if ((url.protocol !== 'https:' && !(isLoopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use HTTPS (HTTP only on localhost/127.0.0.1), without credentials, query, or hash.');
  }
  let cleanPath = url.pathname.replace(/\/+$/, '');
  for (const suffix of ['/chat/completions', '/responses', '/messages']) {
    if (cleanPath.endsWith(suffix)) {
      cleanPath = cleanPath.slice(0, -suffix.length);
      break;
    }
  }
  return `${url.origin}${cleanPath}`;
}

function parseModelsJson(raw: string): string[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return [...new Set(arr.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim()))].slice(0, 50);
  } catch {
    return [];
  }
}

function toView(row: ProviderRow): ExternalProviderView {
  const key = decryptApiKey(row.api_key_enc);
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    apiFormat: row.api_format,
    baseUrl: row.base_url,
    models: parseModelsJson(row.models_json),
    enabled: row.enabled === 1,
    hasApiKey: key.length > 0,
    maskedKey: maskKey(key),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listExternalProviders(): ExternalProviderView[] {
  const rows = getDb()
    .prepare('SELECT * FROM external_providers ORDER BY created_at ASC')
    .all() as ProviderRow[];
  return rows.map(toView);
}

export function getExternalProviderWithSecret(id: string): ExternalProviderSecret | null {
  const row = getDb()
    .prepare('SELECT * FROM external_providers WHERE id = ?')
    .get(id) as ProviderRow | undefined;
  if (!row) return null;
  const apiKey = decryptApiKey(row.api_key_enc);
  return {
    ...toView(row),
    apiKey,
  };
}

export function createExternalProvider(input: {
  name: string;
  preset: string;
  apiFormat: ExternalApiFormat;
  baseUrl: string;
  apiKey?: string;
  models: string[];
  enabled?: boolean;
}): ExternalProviderView {
  const name = input.name.trim();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const models = [...new Set(input.models.map((m) => m.trim()).filter(Boolean))].slice(0, 50);
  if (!models.length) throw new Error('Enter at least one model ID.');
  const db = getDb();
  if (db.prepare('SELECT 1 FROM external_providers WHERE lower(name) = lower(?)').get(name)) {
    throw new Error(`Provider "${name}" already exists.`);
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO external_providers (id, name, preset, api_format, base_url, api_key_enc, models_json, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    input.preset.trim() || 'custom',
    input.apiFormat,
    baseUrl,
    encryptApiKey(input.apiKey ?? ''),
    JSON.stringify(models),
    input.enabled === false ? 0 : 1,
    now,
    now,
  );
  return toView(db.prepare('SELECT * FROM external_providers WHERE id = ?').get(id) as ProviderRow);
}

export function updateExternalProvider(
  id: string,
  input: {
    name?: string;
    preset?: string;
    apiFormat?: ExternalApiFormat;
    baseUrl?: string;
    apiKey?: string;
    models?: string[];
    enabled?: boolean;
  },
): ExternalProviderView | null {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM external_providers WHERE id = ?').get(id) as ProviderRow | undefined;
  if (!existing) return null;

  const name = input.name !== undefined ? input.name.trim() : existing.name;
  if (name.toLowerCase() !== existing.name.toLowerCase()) {
    if (db.prepare('SELECT 1 FROM external_providers WHERE lower(name) = lower(?) AND id != ?').get(name, id)) {
      throw new Error(`Provider "${name}" already exists.`);
    }
  }
  const baseUrl = input.baseUrl !== undefined ? normalizeBaseUrl(input.baseUrl) : existing.base_url;
  const models = input.models !== undefined
    ? [...new Set(input.models.map((m) => m.trim()).filter(Boolean))].slice(0, 50)
    : parseModelsJson(existing.models_json);
  if (!models.length) throw new Error('Enter at least one model ID.');

  const apiKeyEnc = input.apiKey !== undefined && input.apiKey.trim() !== ''
    ? encryptApiKey(input.apiKey)
    : existing.api_key_enc;

  const now = Date.now();
  db.prepare(
    `UPDATE external_providers
     SET name = ?, preset = ?, api_format = ?, base_url = ?, api_key_enc = ?, models_json = ?, enabled = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    name,
    input.preset !== undefined ? input.preset.trim() || 'custom' : existing.preset,
    input.apiFormat ?? existing.api_format,
    baseUrl,
    apiKeyEnc,
    JSON.stringify(models),
    input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled,
    now,
    id,
  );
  return toView(db.prepare('SELECT * FROM external_providers WHERE id = ?').get(id) as ProviderRow);
}

export function deleteExternalProvider(id: string): boolean {
  const info = getDb().prepare('DELETE FROM external_providers WHERE id = ?').run(id);
  return info.changes > 0;
}

export function listExternalCatalogModels(): ExternalCatalogModel[] {
  const providers = listExternalProviders().filter((p) => p.enabled);
  const models: ExternalCatalogModel[] = [];
  for (const p of providers) {
    for (const modelId of p.models) {
      models.push({
        id: `${p.id}:${modelId}`,
        name: `${p.name} · ${modelId}`,
        providerId: p.id,
        providerName: p.name,
        modelId,
        apiFormat: p.apiFormat,
      });
    }
  }
  return models;
}

export function resolveExternalModelSelection(compositeId: string): {
  provider: ExternalProviderSecret;
  modelId: string;
  compositeId: string;
} | null {
  const sep = compositeId.indexOf(':');
  if (sep <= 0) return null;
  const providerId = compositeId.slice(0, sep);
  const modelId = compositeId.slice(sep + 1);
  if (!modelId) return null;
  const provider = getExternalProviderWithSecret(providerId);
  if (!provider || !provider.enabled || !provider.models.includes(modelId)) return null;
  return { provider, modelId, compositeId };
}

export async function fetchProviderModels(params: {
  baseUrl: string;
  apiFormat: ExternalApiFormat;
  apiKey?: string;
}): Promise<string[]> {
  const baseUrl = normalizeBaseUrl(params.baseUrl);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (params.apiKey?.trim()) {
    if (params.apiFormat === 'anthropic-messages') {
      headers['x-api-key'] = params.apiKey.trim();
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.authorization = `Bearer ${params.apiKey.trim()}`;
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${baseUrl}/models`, { headers, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ''}`);
    }
    const json = (await res.json()) as { data?: Array<{ id?: unknown }>; models?: Array<{ id?: unknown; name?: unknown }> };
    const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const ids = [...new Set(
      rawList
        .map((m) => (typeof m?.id === 'string' ? m.id : typeof (m as { name?: unknown })?.name === 'string' ? String((m as { name?: unknown }).name) : ''))
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/[,\r\n]/.test(s)),
    )].slice(0, 100);
    if (!ids.length) throw new Error('No models returned by upstream /models endpoint.');
    return ids;
  } finally {
    clearTimeout(timer);
  }
}

export async function testProviderConnection(params: {
  baseUrl: string;
  apiFormat: ExternalApiFormat;
  apiKey?: string;
  modelId: string;
}): Promise<{ ok: true; detail: string }> {
  const baseUrl = normalizeBaseUrl(params.baseUrl);
  const modelId = params.modelId.trim();
  if (!modelId) throw new Error('Enter a model ID to test.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (params.apiFormat === 'anthropic-messages') {
      if (params.apiKey?.trim()) headers['x-api-key'] = params.apiKey.trim();
      headers['anthropic-version'] = '2023-06-01';
      const res = await fetch(`${baseUrl}/messages`, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: modelId,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
      }
      return { ok: true, detail: `Connected to ${modelId} (Anthropic Messages).` };
    }

    if (params.apiKey?.trim()) headers.authorization = `Bearer ${params.apiKey.trim()}`;
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: modelId,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    }
    return { ok: true, detail: `Connected to ${modelId} (OpenAI-compatible).` };
  } finally {
    clearTimeout(timer);
  }
}
