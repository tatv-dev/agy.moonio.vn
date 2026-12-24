import type { HttpMethod, KeyValueItem, RestAuthConfig, RestBodyType, RestOpenTab } from './types';

export type ParsedCurl = {
  method: HttpMethod;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
};

const VALID_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export function isCurlCommand(raw: string): boolean {
  return /^\s*curl(?:\.exe)?(?:\s|$)/i.test(raw);
}

export function extractParamsFromUrl(rawUrl: string): KeyValueItem[] {
  const qIdx = rawUrl.indexOf('?');
  if (qIdx < 0) return [];
  const query = rawUrl.slice(qIdx + 1).split('#')[0];
  if (!query) return [];
  const items: KeyValueItem[] = [];
  for (const part of query.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const rawVal = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '));
      } catch {
        return s;
      }
    };
    items.push({ key: decode(rawKey), value: decode(rawVal), enabled: true });
  }
  return items;
}

export function applyParamsToUrl(rawUrl: string, params: KeyValueItem[]): string {
  const hashIdx = rawUrl.indexOf('#');
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : '';
  const withoutHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const qIdx = withoutHash.indexOf('?');
  const base = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;

  const active = params.filter((p) => p.enabled && p.key.trim());
  if (active.length === 0) return `${base}${hash}`;
  const query = active
    .map((p) => `${encodeURIComponent(p.key.trim())}=${encodeURIComponent(p.value)}`)
    .join('&');
  return `${base}?${query}${hash}`;
}

function tokenizeShell(input: string): string[] {
  // Join bash (\) and Windows cmd (^) line continuations.
  const normalized = input
    .replace(/\\\r?\n/g, ' ')
    .replace(/\^\r?\n/g, ' ')
    .trim();

  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      i++;
      continue;
    }

    inToken = true;

    // ANSI-C quoting $'...'
    if (ch === '$' && normalized[i + 1] === "'") {
      i += 2;
      while (i < normalized.length && normalized[i] !== "'") {
        if (normalized[i] === '\\' && i + 1 < normalized.length) {
          const next = normalized[i + 1];
          if (next === 'n') current += '\n';
          else if (next === 'r') current += '\r';
          else if (next === 't') current += '\t';
          else current += next;
          i += 2;
        } else {
          current += normalized[i++];
        }
      }
      i++; // skip closing '
      continue;
    }

    if (ch === "'") {
      i++;
      while (i < normalized.length && normalized[i] !== "'") {
        current += normalized[i++];
      }
      i++; // skip closing '
      continue;
    }

    if (ch === '"') {
      i++;
      while (i < normalized.length && normalized[i] !== '"') {
        if (normalized[i] === '\\' && i + 1 < normalized.length) {
          const next = normalized[i + 1];
          if (next === 'n') current += '\n';
          else if (next === 'r') current += '\r';
          else if (next === 't') current += '\t';
          else if (next === '"' || next === '\\' || next === '$') current += next;
          else current += '\\' + next;
          i += 2;
        } else {
          current += normalized[i++];
        }
      }
      i++; // skip closing "
      continue;
    }

    if ((ch === '\\' || ch === '^') && i + 1 < normalized.length) {
      current += normalized[i + 1];
      i += 2;
      continue;
    }

    current += ch;
    i++;
  }

  if (inToken) tokens.push(current);
  return tokens;
}

export function parseCurlCommand(raw: string): ParsedCurl {
  const tokens = tokenizeShell(raw);
  if (tokens.length === 0) {
    throw new Error('Empty cURL command');
  }

  let idx = /^curl(?:\.exe)?$/i.test(tokens[0]) ? 1 : 0;
  let explicitMethod: HttpMethod | null = null;
  let url = '';
  const headers: KeyValueItem[] = [];
  let auth: RestAuthConfig = { type: 'none' };
  const dataParts: string[] = [];
  let sawUrlEncodedFlag = false;
  let sawJsonFlag = false;
  let contentType = '';

  const nextArg = () => (idx + 1 < tokens.length ? tokens[++idx] : '');

  const pushHeader = (rawHeader: string) => {
    const colon = rawHeader.indexOf(':');
    if (colon <= 0) return;
    const key = rawHeader.slice(0, colon).trim();
    const value = rawHeader.slice(colon + 1).trim();
    const lower = key.toLowerCase();

    if (lower === 'content-type') contentType = value.toLowerCase();

    if (lower === 'authorization') {
      if (/^bearer\s+/i.test(value)) {
        auth = { type: 'bearer', token: value.replace(/^bearer\s+/i, '').trim() };
        return;
      }
      if (/^basic\s+/i.test(value)) {
        try {
          const decoded = atob(value.replace(/^basic\s+/i, '').trim());
          const sep = decoded.indexOf(':');
          auth = {
            type: 'basic',
            username: sep >= 0 ? decoded.slice(0, sep) : decoded,
            password: sep >= 0 ? decoded.slice(sep + 1) : '',
          };
          return;
        } catch {
          // Keep as header if invalid base64
        }
      }
    }

    headers.push({ key, value, enabled: true });
  };

  for (; idx < tokens.length; idx++) {
    const tok = tokens[idx];

    if (tok === '-X' || tok === '--request') {
      const m = nextArg().toUpperCase() as HttpMethod;
      if (VALID_METHODS.has(m)) explicitMethod = m;
    } else if (tok.startsWith('-X') && tok.length > 2) {
      const m = tok.slice(2).toUpperCase() as HttpMethod;
      if (VALID_METHODS.has(m)) explicitMethod = m;
    } else if (tok === '--url') {
      url = nextArg();
    } else if (tok === '-H' || tok === '--header') {
      pushHeader(nextArg());
    } else if (tok === '-u' || tok === '--user') {
      const creds = nextArg();
      const sep = creds.indexOf(':');
      auth = {
        type: 'basic',
        username: sep >= 0 ? creds.slice(0, sep) : creds,
        password: sep >= 0 ? creds.slice(sep + 1) : '',
      };
    } else if (tok === '-b' || tok === '--cookie') {
      headers.push({ key: 'Cookie', value: nextArg(), enabled: true });
    } else if (tok === '-A' || tok === '--user-agent') {
      headers.push({ key: 'User-Agent', value: nextArg(), enabled: true });
    } else if (tok === '-e' || tok === '--referer') {
      headers.push({ key: 'Referer', value: nextArg(), enabled: true });
    } else if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii'
    ) {
      dataParts.push(nextArg());
    } else if (tok === '--data-urlencode') {
      sawUrlEncodedFlag = true;
      dataParts.push(nextArg());
    } else if (tok === '--json') {
      sawJsonFlag = true;
      dataParts.push(nextArg());
    } else if (tok === '-I' || tok === '--head') {
      explicitMethod = 'HEAD';
    } else if (tok === '-G' || tok === '--get') {
      explicitMethod = 'GET';
    } else if (
      tok === '-L' ||
      tok === '--location' ||
      tok === '-k' ||
      tok === '--insecure' ||
      tok === '-s' ||
      tok === '--silent' ||
      tok === '-S' ||
      tok === '--show-error' ||
      tok === '-v' ||
      tok === '--verbose' ||
      tok === '-i' ||
      tok === '--include' ||
      tok === '--compressed' ||
      tok === '--http1.1' ||
      tok === '--http2' ||
      tok === '-f' ||
      tok === '--fail'
    ) {
      continue;
    } else if (
      tok === '-o' ||
      tok === '--output' ||
      tok === '--connect-timeout' ||
      tok === '-m' ||
      tok === '--max-time' ||
      tok === '-x' ||
      tok === '--proxy'
    ) {
      nextArg();
    } else if (!tok.startsWith('-')) {
      if (!url) url = tok;
    }
  }

  if (!url) {
    throw new Error('Could not find URL in cURL command');
  }

  const params = extractParamsFromUrl(url);
  const syncedUrl = applyParamsToUrl(url, params);

  let bodyType: RestBodyType = 'none';
  let bodyContent = '';
  if (dataParts.length > 0) {
    const isUrlEncoded = sawUrlEncodedFlag || contentType.includes('application/x-www-form-urlencoded');
    const joined = dataParts.join(isUrlEncoded ? '&' : '\n');
    const looksJson = sawJsonFlag || contentType.includes('json') || /^\s*[\[{]/.test(joined);
    if (looksJson) {
      try {
        bodyContent = JSON.stringify(JSON.parse(joined), null, 2);
        bodyType = 'json';
      } catch {
        bodyContent = joined;
        bodyType = sawJsonFlag || contentType.includes('json') ? 'json' : isUrlEncoded ? 'urlencoded' : 'raw';
      }
    } else {
      bodyContent = joined;
      bodyType = isUrlEncoded ? 'urlencoded' : 'raw';
    }
  }

  const method: HttpMethod = explicitMethod ?? (dataParts.length > 0 ? 'POST' : 'GET');

  return {
    method,
    url: syncedUrl,
    params,
    headers,
    auth,
    bodyType,
    bodyContent,
  };
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export function buildCurlCommand(tab: RestOpenTab): string {
  let finalUrl = applyParamsToUrl(tab.url.trim(), tab.params);
  if (finalUrl && !/^https?:\/\//i.test(finalUrl)) {
    finalUrl = `http://${finalUrl}`;
  }

  const lines: string[] = [`curl -X ${tab.method} ${shellQuote(finalUrl || 'http://localhost')}`];

  for (const h of tab.headers) {
    if (h.enabled && h.key.trim()) {
      lines.push(`  -H ${shellQuote(`${h.key.trim()}: ${h.value}`)}`);
    }
  }

  if (tab.auth.type === 'bearer' && tab.auth.token) {
    lines.push(`  -H ${shellQuote(`Authorization: Bearer ${tab.auth.token}`)}`);
  } else if (tab.auth.type === 'basic') {
    lines.push(`  -u ${shellQuote(`${tab.auth.username}:${tab.auth.password}`)}`);
  } else if (tab.auth.type === 'apikey' && tab.auth.key.trim() && tab.auth.addTo === 'header') {
    lines.push(`  -H ${shellQuote(`${tab.auth.key.trim()}: ${tab.auth.value}`)}`);
  }

  if (tab.method !== 'GET' && tab.method !== 'HEAD' && tab.bodyType !== 'none' && tab.bodyContent) {
    const hasCt = tab.headers.some((h) => h.enabled && h.key.trim().toLowerCase() === 'content-type');
    if (!hasCt) {
      if (tab.bodyType === 'json') lines.push(`  -H 'Content-Type: application/json'`);
      else if (tab.bodyType === 'urlencoded') lines.push(`  -H 'Content-Type: application/x-www-form-urlencoded'`);
    }
    lines.push(`  --data-raw ${shellQuote(tab.bodyContent)}`);
  }

  return lines.join(' \\\n');
}
