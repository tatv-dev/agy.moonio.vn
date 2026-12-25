import { applyParamsToUrl, buildCurlCommand } from './curl';
import type { RestOpenTab } from './types';

export const CODE_LANGUAGES = ['curl', 'fetch', 'axios', 'python', 'php'] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export const CODE_LANGUAGE_LABELS: Record<CodeLanguage, string> = {
  curl: 'cURL',
  fetch: 'Fetch (JS)',
  axios: 'Axios',
  python: 'Python',
  php: 'PHP (cURL)',
};

function resolveEffectiveRequest(tab: RestOpenTab) {
  let url = applyParamsToUrl(tab.url.trim() || 'https://api.example.com', tab.params);
  const headers: Record<string, string> = {};

  for (const h of tab.headers) {
    if (h.enabled && h.key.trim()) {
      headers[h.key.trim()] = h.value;
    }
  }

  if (tab.auth.type === 'bearer' && tab.auth.token) {
    headers.Authorization = `Bearer ${tab.auth.token}`;
  } else if (tab.auth.type === 'basic') {
    headers.Authorization = `Basic ${btoa(`${tab.auth.username}:${tab.auth.password}`)}`;
  } else if (tab.auth.type === 'apikey' && tab.auth.key) {
    if (tab.auth.addTo === 'header') {
      headers[tab.auth.key] = tab.auth.value;
    } else {
      const sep = url.includes('?') ? '&' : '?';
      url += `${sep}${encodeURIComponent(tab.auth.key)}=${encodeURIComponent(tab.auth.value)}`;
    }
  }

  const hasBody = tab.method !== 'GET' && tab.method !== 'HEAD' && tab.bodyType !== 'none' && tab.bodyContent.length > 0;
  if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    if (tab.bodyType === 'json') headers['Content-Type'] = 'application/json';
    else if (tab.bodyType === 'urlencoded') headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }

  return {
    method: tab.method,
    url,
    headers,
    bodyType: tab.bodyType,
    body: hasBody ? tab.bodyContent : '',
  };
}

function escapePhpSingle(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function generateCodeSnippet(tab: RestOpenTab, lang: CodeLanguage): string {
  if (lang === 'curl') return buildCurlCommand(tab);

  const req = resolveEffectiveRequest(tab);
  const headerEntries = Object.entries(req.headers);

  if (lang === 'fetch') {
    const lines: string[] = [`const response = await fetch(${JSON.stringify(req.url)}, {`];
    lines.push(`  method: ${JSON.stringify(req.method)},`);
    if (headerEntries.length) {
      lines.push(`  headers: ${JSON.stringify(req.headers, null, 4).replace(/\n/g, '\n  ')},`);
    }
    if (req.body) {
      if (req.bodyType === 'json') {
        try {
          const parsed = JSON.parse(req.body);
          lines.push(`  body: JSON.stringify(${JSON.stringify(parsed, null, 4).replace(/\n/g, '\n  ')}),`);
        } catch {
          lines.push(`  body: ${JSON.stringify(req.body)},`);
        }
      } else {
        lines.push(`  body: ${JSON.stringify(req.body)},`);
      }
    }
    lines.push('});');
    lines.push('const data = await response.json();');
    lines.push('console.log(data);');
    return lines.join('\n');
  }

  if (lang === 'axios') {
    const lines: string[] = [
      `import axios from 'axios';`,
      '',
      `const { data } = await axios({`,
      `  method: ${JSON.stringify(req.method.toLowerCase())},`,
      `  url: ${JSON.stringify(req.url)},`,
    ];
    if (headerEntries.length) {
      lines.push(`  headers: ${JSON.stringify(req.headers, null, 4).replace(/\n/g, '\n  ')},`);
    }
    if (req.body) {
      if (req.bodyType === 'json') {
        try {
          const parsed = JSON.parse(req.body);
          lines.push(`  data: ${JSON.stringify(parsed, null, 4).replace(/\n/g, '\n  ')},`);
        } catch {
          lines.push(`  data: ${JSON.stringify(req.body)},`);
        }
      } else {
        lines.push(`  data: ${JSON.stringify(req.body)},`);
      }
    }
    lines.push('});');
    lines.push('console.log(data);');
    return lines.join('\n');
  }

  if (lang === 'python') {
    const lines: string[] = ['import requests', ''];
    lines.push(`url = ${JSON.stringify(req.url)}`);
    if (headerEntries.length) {
      lines.push(`headers = ${JSON.stringify(req.headers, null, 4)}`);
    }
    let bodyArg = '';
    if (req.body) {
      if (req.bodyType === 'json') {
        lines.push(`payload = ${req.body}`);
        bodyArg = ', json=payload';
      } else {
        lines.push(`payload = ${JSON.stringify(req.body)}`);
        bodyArg = ', data=payload';
      }
    }
    const headersArg = headerEntries.length ? ', headers=headers' : '';
    lines.push(`response = requests.request(${JSON.stringify(req.method)}, url${headersArg}${bodyArg})`);
    lines.push('print(response.status_code, response.text)');
    return lines.join('\n');
  }

  // PHP (cURL)
  const lines: string[] = [
    '<?php',
    '$ch = curl_init();',
    'curl_setopt_array($ch, [',
    `  CURLOPT_URL => '${escapePhpSingle(req.url)}',`,
    '  CURLOPT_RETURNTRANSFER => true,',
    `  CURLOPT_CUSTOMREQUEST => '${escapePhpSingle(req.method)}',`,
  ];
  if (headerEntries.length) {
    lines.push('  CURLOPT_HTTPHEADER => [');
    for (const [k, v] of headerEntries) {
      lines.push(`    '${escapePhpSingle(`${k}: ${v}`)}',`);
    }
    lines.push('  ],');
  }
  if (req.body) {
    lines.push(`  CURLOPT_POSTFIELDS => '${escapePhpSingle(req.body)}',`);
  }
  lines.push(']);');
  lines.push('$response = curl_exec($ch);');
  lines.push('curl_close($ch);');
  lines.push('echo $response;');
  return lines.join('\n');
}
