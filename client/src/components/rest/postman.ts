import { applyParamsToUrl, extractParamsFromUrl } from './curl';
import type {
  HttpMethod,
  KeyValueItem,
  RestAuthConfig,
  RestBodyType,
  RestCollection,
  RestEnvironment,
  RestRequest,
} from './types';

const VALID_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export type ImportedRestRequest = {
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  preScript: string;
  postScript: string;
};

export type ImportedRestFolder = {
  name: string;
  requests: ImportedRestRequest[];
  folders: ImportedRestFolder[];
};

export type PostmanImportResult =
  | {
      kind: 'collection';
      name: string;
      requests: ImportedRestRequest[];
      folders: ImportedRestFolder[];
      variables: KeyValueItem[];
    }
  | {
      kind: 'environment';
      name: string;
      variables: KeyValueItem[];
    };

function readAuthKv(list: unknown, key: string): string {
  if (!Array.isArray(list)) return '';
  const found = list.find((item) => item && typeof item === 'object' && (item as { key?: string }).key === key) as
    | { value?: unknown }
    | undefined;
  return found?.value != null ? String(found.value) : '';
}

function parsePostmanAuth(rawAuth: unknown): RestAuthConfig | null {
  if (!rawAuth || typeof rawAuth !== 'object') return null;
  const auth = rawAuth as Record<string, unknown>;
  const type = typeof auth.type === 'string' ? auth.type.toLowerCase() : '';
  if (type === 'noauth') return { type: 'none' };
  if (type === 'bearer') {
    const token =
      typeof auth.bearer === 'object' && !Array.isArray(auth.bearer) && auth.bearer !== null
        ? String((auth.bearer as { token?: unknown }).token ?? '')
        : readAuthKv(auth.bearer, 'token');
    return { type: 'bearer', token };
  }
  if (type === 'basic') {
    if (typeof auth.basic === 'object' && !Array.isArray(auth.basic) && auth.basic !== null) {
      const b = auth.basic as { username?: unknown; password?: unknown };
      return { type: 'basic', username: String(b.username ?? ''), password: String(b.password ?? '') };
    }
    return {
      type: 'basic',
      username: readAuthKv(auth.basic, 'username'),
      password: readAuthKv(auth.basic, 'password'),
    };
  }
  if (type === 'apikey') {
    if (typeof auth.apikey === 'object' && !Array.isArray(auth.apikey) && auth.apikey !== null) {
      const a = auth.apikey as { key?: unknown; value?: unknown; in?: unknown };
      return {
        type: 'apikey',
        key: String(a.key ?? ''),
        value: String(a.value ?? ''),
        addTo: a.in === 'query' ? 'query' : 'header',
      };
    }
    return {
      type: 'apikey',
      key: readAuthKv(auth.apikey, 'key'),
      value: readAuthKv(auth.apikey, 'value'),
      addTo: readAuthKv(auth.apikey, 'in') === 'query' ? 'query' : 'header',
    };
  }
  return null;
}

function parsePostmanUrl(rawUrl: unknown): { url: string; params: KeyValueItem[] } {
  if (typeof rawUrl === 'string') {
    const params = extractParamsFromUrl(rawUrl);
    return { url: rawUrl, params };
  }
  if (!rawUrl || typeof rawUrl !== 'object') {
    return { url: '', params: [] };
  }
  const u = rawUrl as {
    raw?: unknown;
    protocol?: unknown;
    host?: unknown;
    port?: unknown;
    path?: unknown;
    query?: unknown;
  };

  let baseUrl = typeof u.raw === 'string' ? u.raw : '';
  if (!baseUrl) {
    const proto = typeof u.protocol === 'string' && u.protocol ? `${u.protocol}://` : 'https://';
    const host = Array.isArray(u.host) ? u.host.join('.') : typeof u.host === 'string' ? u.host : '';
    const port = u.port ? `:${u.port}` : '';
    const path = Array.isArray(u.path) ? '/' + u.path.join('/') : typeof u.path === 'string' ? u.path : '';
    baseUrl = host ? `${proto}${host}${port}${path}` : '';
  }

  let params: KeyValueItem[] = [];
  if (Array.isArray(u.query) && u.query.length > 0) {
    params = u.query
      .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
      .map((q) => ({
        key: String(q.key ?? ''),
        value: String(q.value ?? ''),
        enabled: q.disabled !== true,
      }))
      .filter((q) => q.key.trim().length > 0);
  } else {
    params = extractParamsFromUrl(baseUrl);
  }

  return {
    url: params.length > 0 ? applyParamsToUrl(baseUrl, params) : baseUrl,
    params,
  };
}

function parsePostmanBody(rawBody: unknown, headers: KeyValueItem[]): { bodyType: RestBodyType; bodyContent: string } {
  if (!rawBody || typeof rawBody !== 'object') return { bodyType: 'none', bodyContent: '' };
  const b = rawBody as Record<string, unknown>;
  const mode = typeof b.mode === 'string' ? b.mode.toLowerCase() : '';
  if (mode === 'raw') {
    const raw = typeof b.raw === 'string' ? b.raw : '';
    const rawLang =
      b.options && typeof b.options === 'object'
        ? String(((b.options as { raw?: { language?: unknown } }).raw?.language ?? '')).toLowerCase()
        : '';
    const ctHeader = headers.find((h) => h.enabled && h.key.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
    const isJson = rawLang === 'json' || ctHeader.includes('json') || /^\s*[\[{]/.test(raw);
    if (isJson) {
      try {
        return { bodyType: 'json', bodyContent: JSON.stringify(JSON.parse(raw), null, 2) };
      } catch {
        return { bodyType: rawLang === 'json' || ctHeader.includes('json') ? 'json' : 'raw', bodyContent: raw };
      }
    }
    return { bodyType: 'raw', bodyContent: raw };
  }
  if (mode === 'urlencoded' && Array.isArray(b.urlencoded)) {
    const pairs = b.urlencoded
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && item.disabled !== true))
      .map((item) => `${encodeURIComponent(String(item.key ?? ''))}=${encodeURIComponent(String(item.value ?? ''))}`)
      .filter(Boolean);
    return { bodyType: 'urlencoded', bodyContent: pairs.join('&') };
  }
  if (mode === 'graphql' && b.graphql && typeof b.graphql === 'object') {
    const g = b.graphql as { query?: unknown; variables?: unknown };
    let variables: unknown = {};
    if (typeof g.variables === 'string' && g.variables.trim()) {
      try {
        variables = JSON.parse(g.variables);
      } catch {
        variables = g.variables;
      }
    }
    return {
      bodyType: 'json',
      bodyContent: JSON.stringify({ query: String(g.query ?? ''), variables }, null, 2),
    };
  }
  return { bodyType: 'none', bodyContent: '' };
}

function parseVariablesArray(rawVars: unknown): KeyValueItem[] {
  if (!Array.isArray(rawVars)) return [];
  return rawVars
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
    .map((v) => ({
      key: String(v.key ?? ''),
      value: String(v.value ?? ''),
      enabled: v.enabled !== false && v.disabled !== true,
    }))
    .filter((v) => v.key.trim().length > 0);
}

export function parsePostmanJson(rawText: string): PostmanImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON file');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected a Postman Collection or Environment JSON object');
  }
  const obj = parsed as Record<string, unknown>;

  // Postman Environment JSON
  if (Array.isArray(obj.values) && typeof obj.name === 'string' && !Array.isArray(obj.item)) {
    return {
      kind: 'environment',
      name: obj.name.trim() || 'Imported Environment',
      variables: parseVariablesArray(obj.values),
    };
  }

  // Postman Collection v2.0 / v2.1 JSON
  if (!Array.isArray(obj.item)) {
    throw new Error('Unsupported JSON format. Export as Postman Collection v2.1 or Environment JSON.');
  }

  const info = obj.info && typeof obj.info === 'object' ? (obj.info as Record<string, unknown>) : {};
  const colName = typeof info.name === 'string' && info.name.trim() ? info.name.trim() : 'Imported Collection';
  const rootAuth = parsePostmanAuth(obj.auth) ?? { type: 'none' };
  const rootRequests: ImportedRestRequest[] = [];
  const rootFolders: ImportedRestFolder[] = [];

  const visit = (
    items: unknown[],
    targetRequests: ImportedRestRequest[],
    targetFolders: ImportedRestFolder[],
    inheritedAuth: RestAuthConfig,
  ) => {
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const itemName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Untitled';
      const itemAuth = parsePostmanAuth(item.auth) ?? inheritedAuth;

      if (Array.isArray(item.item)) {
        const subFolder: ImportedRestFolder = {
          name: itemName.slice(0, 118),
          requests: [],
          folders: [],
        };
        targetFolders.push(subFolder);
        visit(item.item, subFolder.requests, subFolder.folders, itemAuth);
        continue;
      }

      if (!item.request || typeof item.request !== 'object') continue;
      const req = item.request as Record<string, unknown>;
      const rawMethod = typeof req.method === 'string' ? req.method.toUpperCase() : 'GET';
      const method: HttpMethod = VALID_METHODS.has(rawMethod as HttpMethod) ? (rawMethod as HttpMethod) : 'GET';
      const { url, params } = parsePostmanUrl(req.url);
      const headers: KeyValueItem[] = Array.isArray(req.header)
        ? req.header
            .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
            .map((h) => ({
              key: String(h.key ?? ''),
              value: String(h.value ?? ''),
              enabled: h.disabled !== true,
            }))
            .filter((h) => h.key.trim().length > 0)
        : [];
      const reqAuth = parsePostmanAuth(req.auth) ?? itemAuth;
      const { bodyType, bodyContent } = parsePostmanBody(req.body, headers);

      let preScript = '';
      let postScript = '';
      if (Array.isArray(item.event)) {
        for (const ev of item.event) {
          if (!ev || typeof ev !== 'object') continue;
          const e = ev as { listen?: unknown; script?: { exec?: unknown } };
          const lines = Array.isArray(e.script?.exec)
            ? e.script.exec.map((l) => String(l ?? '')).join('\n')
            : typeof e.script?.exec === 'string'
              ? e.script.exec
              : '';
          if (!lines.trim()) continue;
          if (e.listen === 'prerequest') preScript = preScript ? `${preScript}\n${lines}` : lines;
          else if (e.listen === 'test') postScript = postScript ? `${postScript}\n${lines}` : lines;
        }
      }

      targetRequests.push({
        name: itemName.slice(0, 155),
        method,
        url,
        params,
        headers,
        auth: reqAuth,
        bodyType,
        bodyContent,
        preScript,
        postScript,
      });
    }
  };

  visit(obj.item, rootRequests, rootFolders, rootAuth);

  return {
    kind: 'collection',
    name: colName.slice(0, 118),
    requests: rootRequests,
    folders: rootFolders,
    variables: parseVariablesArray(obj.variable),
  };
}

function serializePostmanRequest(r: RestRequest) {
  const events: Array<{ listen: string; script: { type: string; exec: string[] } }> = [];
  if (r.preScript?.trim()) {
    events.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: r.preScript.split(/\r?\n/) } });
  }
  if (r.postScript?.trim()) {
    events.push({ listen: 'test', script: { type: 'text/javascript', exec: r.postScript.split(/\r?\n/) } });
  }
  return {
    name: r.name,
    ...(events.length ? { event: events } : {}),
    request: {
      method: r.method,
      header: r.headers.map((h) => ({ key: h.key, value: h.value, disabled: !h.enabled })),
      url: {
        raw: applyParamsToUrl(r.url, r.params),
        query: r.params.map((p) => ({ key: p.key, value: p.value, disabled: !p.enabled })),
      },
      ...(r.auth.type === 'bearer'
        ? { auth: { type: 'bearer', bearer: [{ key: 'token', value: r.auth.token, type: 'string' }] } }
        : r.auth.type === 'basic'
          ? {
              auth: {
                type: 'basic',
                basic: [
                  { key: 'username', value: r.auth.username, type: 'string' },
                  { key: 'password', value: r.auth.password, type: 'string' },
                ],
              },
            }
          : r.auth.type === 'apikey'
            ? {
                auth: {
                  type: 'apikey',
                  apikey: [
                    { key: 'key', value: r.auth.key, type: 'string' },
                    { key: 'value', value: r.auth.value, type: 'string' },
                    { key: 'in', value: r.auth.addTo, type: 'string' },
                  ],
                },
              }
            : {}),
      ...(r.bodyType === 'json'
        ? { body: { mode: 'raw', raw: r.bodyContent, options: { raw: { language: 'json' } } } }
        : r.bodyType === 'raw'
          ? { body: { mode: 'raw', raw: r.bodyContent } }
          : r.bodyType === 'urlencoded'
            ? {
                body: {
                  mode: 'urlencoded',
                  urlencoded: r.bodyContent
                    .split('&')
                    .filter(Boolean)
                    .map((pair) => {
                      const eq = pair.indexOf('=');
                      return {
                        key: decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair),
                        value: decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : ''),
                      };
                    }),
                },
              }
            : {}),
    },
  };
}

export function exportPostmanCollection(
  collection: RestCollection,
  requests: RestRequest[],
  allCollections: RestCollection[] = [],
): string {
  const buildFolderItems = (parentId: string): unknown[] => {
    const childCols = allCollections.filter((c) => c.parentId === parentId);
    const childReqs = requests.filter((r) => r.collectionId === parentId);
    return [
      ...childCols.map((sub) => ({
        name: sub.name,
        item: buildFolderItems(sub.id),
      })),
      ...childReqs.map(serializePostmanRequest),
    ];
  };

  const payload = {
    info: {
      name: collection.name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: buildFolderItems(collection.id),
  };
  return JSON.stringify(payload, null, 2);
}

export function exportPostmanEnvironment(env: RestEnvironment): string {
  return JSON.stringify(
    {
      id: env.id,
      name: env.name,
      values: env.variables.map((v) => ({
        key: v.key,
        value: v.value,
        type: 'default',
        enabled: v.enabled,
      })),
      _postman_variable_scope: 'environment',
    },
    null,
    2,
  );
}

function resolveDynamicVar(key: string): string | null {
  switch (key) {
    case '$timestamp':
      return String(Math.floor(Date.now() / 1000));
    case '$isoTimestamp':
      return new Date().toISOString();
    case '$guid':
      return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    case '$randomInt':
      return String(Math.floor(Math.random() * 1000));
    default:
      return null;
  }
}

export function interpolateVariables(text: string, variables: KeyValueItem[]): string {
  if (!text || !text.includes('{{')) return text;
  const map = new Map<string, string>();
  for (const v of variables) {
    if (v.enabled && v.key.trim()) map.set(v.key.trim(), v.value);
  }
  return text.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (full, key: string) => {
    if (map.has(key)) return map.get(key)!;
    const dyn = resolveDynamicVar(key);
    return dyn !== null ? dyn : full;
  });
}
