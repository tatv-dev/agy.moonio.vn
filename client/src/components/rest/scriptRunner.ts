import type {
  KeyValueItem,
  RestResponse,
  RestScriptEnvChange,
  RestScriptLog,
  RestScriptRunResult,
  RestScriptTestResult,
} from './types';

function formatLogArg(val: unknown): string {
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function createExpect(actual: unknown, negated = false) {
  const check = (cond: boolean, msg: string) => {
    const ok = negated ? !cond : cond;
    if (!ok) throw new Error(negated ? `Did not expect: ${msg}` : msg);
  };

  const api = {
    get to() { return api; },
    get be() { return api; },
    get have() { return api; },
    get not() { return createExpect(actual, !negated); },
    equal(expected: unknown) {
      check(actual === expected, `Expected ${JSON.stringify(actual)} to equal ${JSON.stringify(expected)}`);
    },
    eql(expected: unknown) {
      check(
        JSON.stringify(actual) === JSON.stringify(expected),
        `Expected ${JSON.stringify(actual)} to deep-equal ${JSON.stringify(expected)}`,
      );
    },
    a(typeName: string) {
      const actualType = Array.isArray(actual) ? 'array' : actual === null ? 'null' : typeof actual;
      check(actualType === typeName.toLowerCase(), `Expected type "${actualType}" to be "${typeName}"`);
    },
    an(typeName: string) {
      api.a(typeName);
    },
    include(item: unknown) {
      const ok =
        typeof actual === 'string'
          ? actual.includes(String(item))
          : Array.isArray(actual)
            ? actual.includes(item)
            : Boolean(actual && typeof actual === 'object' && String(item) in (actual as Record<string, unknown>));
      check(ok, `Expected ${JSON.stringify(actual)} to include ${JSON.stringify(item)}`);
    },
    property(key: string, val?: unknown) {
      const has = Boolean(actual && typeof actual === 'object' && key in (actual as Record<string, unknown>));
      if (arguments.length >= 2) {
        const propVal = has ? (actual as Record<string, unknown>)[key] : undefined;
        check(has && propVal === val, `Expected property "${key}" to equal ${JSON.stringify(val)}`);
      } else {
        check(has, `Expected object to have property "${key}"`);
      }
    },
    above(n: number) {
      check(typeof actual === 'number' && actual > n, `Expected ${actual} to be above ${n}`);
    },
    below(n: number) {
      check(typeof actual === 'number' && actual < n, `Expected ${actual} to be below ${n}`);
    },
    get ok() {
      check(Boolean(actual), `Expected ${JSON.stringify(actual)} to be truthy`);
      return undefined;
    },
    get true() {
      check(actual === true, `Expected ${JSON.stringify(actual)} to be true`);
      return undefined;
    },
    get false() {
      check(actual === false, `Expected ${JSON.stringify(actual)} to be false`);
      return undefined;
    },
  };

  return api;
}

export function runRestScript(
  phase: 'pre' | 'post',
  code: string,
  ctx: {
    env: Map<string, string>;
    request: {
      method: string;
      url: string;
      headers: KeyValueItem[];
      bodyContent: string;
    };
    response?: RestResponse;
  },
): RestScriptRunResult {
  const tests: RestScriptTestResult[] = [];
  const logs: RestScriptLog[] = [];
  const envChanges: RestScriptEnvChange[] = [];

  if (!code.trim()) {
    return { tests, logs, envChanges };
  }

  const envApi = {
    get(key: string) {
      return ctx.env.get(key);
    },
    has(key: string) {
      return ctx.env.has(key);
    },
    set(key: string, value: unknown) {
      const k = String(key).trim();
      if (!k) return;
      const v = value == null ? '' : String(value);
      ctx.env.set(k, v);
      envChanges.push({ action: 'set', key: k, value: v });
    },
    unset(key: string) {
      const k = String(key).trim();
      if (!k) return;
      ctx.env.delete(k);
      envChanges.push({ action: 'unset', key: k });
    },
  };

  const responseApi = ctx.response
    ? {
        code: ctx.response.status,
        status: ctx.response.statusText,
        responseTime: ctx.response.durationMs,
        responseSize: ctx.response.sizeBytes,
        headers: Object.fromEntries(ctx.response.headers),
        text: () => ctx.response!.body,
        json: () => JSON.parse(ctx.response!.body),
        to: {
          have: {
            status(expected: number) {
              if (ctx.response!.status !== expected) {
                throw new Error(`Expected status ${expected}, got ${ctx.response!.status}`);
              }
            },
          },
        },
      }
    : undefined;

  const pm = {
    environment: envApi,
    variables: envApi,
    request: {
      method: ctx.request.method,
      url: ctx.request.url,
      headers: Object.fromEntries(ctx.request.headers.filter((h) => h.enabled && h.key).map((h) => [h.key, h.value])),
      body: ctx.request.bodyContent,
    },
    ...(phase === 'post' && responseApi ? { response: responseApi } : {}),
    test(name: string, fn: () => void) {
      try {
        fn();
        tests.push({ name: String(name || 'Test'), passed: true });
      } catch (err) {
        tests.push({
          name: String(name || 'Test'),
          passed: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    expect: (actual: unknown) => createExpect(actual),
  };

  const scriptConsole = {
    log: (...args: unknown[]) => logs.push({ level: 'log', text: args.map(formatLogArg).join(' ') }),
    warn: (...args: unknown[]) => logs.push({ level: 'warn', text: args.map(formatLogArg).join(' ') }),
    error: (...args: unknown[]) => logs.push({ level: 'error', text: args.map(formatLogArg).join(' ') }),
  };

  try {
    const fn = new Function('pm', 'console', `"use strict";\n${code}`);
    fn(pm, scriptConsole);
    return { tests, logs, envChanges };
  } catch (err) {
    return {
      tests,
      logs,
      envChanges,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
