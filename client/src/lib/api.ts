export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    const isHtml = contentType.includes('text/html') || text.trimStart().startsWith('<');
    const errObj = data as { error?: string; message?: string };
    const detail =
      errObj.error && errObj.error !== 'Internal Server Error'
        ? errObj.error
        : errObj.message || errObj.error;
    const message = isHtml
      ? `Request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''})`
      : detail || `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }

  return data as T;
}

export function buildWsUrl(path: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}
