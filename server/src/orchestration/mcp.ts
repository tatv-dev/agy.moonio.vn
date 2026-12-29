import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const serverName = 'delegation';
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const versionPattern = /^\d{4}-\d{2}-\d{2}$/;
const maxBodyBytes = 1024 * 1024;
type Call = (name: string, args: unknown) => Promise<unknown>;

function tool(name: string, description: string, fields: Record<string, string>) {
  const properties = Object.fromEntries(Object.entries(fields).map(([key, description]) =>
    [key, { type: 'string', minLength: 1, description }]));
  return { name, description, inputSchema: {
    type: 'object', properties, required: Object.keys(fields), additionalProperties: false,
  } };
}

const id = 'Subagent ID returned by spawn_subagent.';
const tools = [
  tool('list_available_models', 'Only use when AGY Orchestrator is explicitly enabled in the current turn. List approved worker models and their exact IDs.', {}),
  tool('spawn_subagent', 'Only use when AGY Orchestrator is explicitly enabled in the current turn. Delegate a task for a text-only proposal without writes.', {
    model: 'Exact model ID returned by list_available_models, not a display name.',
    task: 'Task to answer with a text-only proposal, without writes.',
  }),
  tool('get_subagent_status', 'Check progress of a delegated subagent without waiting for completion.', { id }),
  tool('get_subagent_result', 'Waits for the delegated subagent to finish and returns its text-only result.', { id }),
  tool('send_subagent_message', 'Send follow-up instructions to a completed delegated subagent.', { id, message: 'Message to send.' }),
  tool('cancel_subagent', 'Cancel a delegated subagent task.', { id }),
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function dispatch(body: unknown, call: Call, res: ServerResponse) {
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' ||
      (body.id !== undefined && typeof body.id !== 'string' && !Number.isSafeInteger(body.id))) {
    return json(res, 400, rpcError(null, -32600, 'Invalid request'));
  }
  const { id, method, params = {} } = body;
  // Notifications are one-way. Never execute a tool without a request ID.
  if (id === undefined) {
    res.writeHead(202).end();
    return;
  }
  const result = (result: unknown) => json(res, 200, { jsonrpc: '2.0', id, result });
  const invalid = () => json(res, 200, rpcError(id, -32602, 'Invalid parameters'));
  if (!isObject(params)) return invalid();
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      return result({
        protocolVersion: typeof requested === 'string' && versions.includes(requested) ? requested : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: serverName, version: '1.0.0' },
      });
    }
    case 'ping': return result({});
    case 'tools/list': return result({ tools });
    case 'tools/call': {
      const spec = tools.find(tool => tool.name === params.name);
      const { arguments: args = {} } = params;
      if (!spec || !isObject(args)) return invalid();
      const keys = spec.inputSchema.required;
      if (Object.keys(args).length !== keys.length ||
          keys.some(key => typeof args[key] !== 'string' || !args[key].trim())) return invalid();
      try {
        const value = await call(spec.name, args);
        const text = typeof value === 'string' ? value : JSON.stringify(value) ?? 'null';
        return result({ content: [{ type: 'text', text }] });
      } catch {
        // Do not forward provider exceptions, which may contain credentials.
        return result({ isError: true, content: [{ type: 'text', text: 'Delegation tool failed.' }] });
      }
    }
    default: return json(res, 200, rpcError(id, -32601, 'Method not found'));
  }
}

/** One stateless, JSON-response Streamable HTTP endpoint per ACP session. */
export async function createDelegationMcp(call: Call): Promise<{
  config: { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] };
  close: () => void;
}> {
  const bearer = `Bearer ${randomBytes(32).toString('base64url')}`;
  const expected = Buffer.from(bearer);
  // Allow long-running get_subagent_result waits (subagent jobs can take up to 90s).
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 120_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const reject = (status: number) => { res.writeHead(status, { Connection: 'close' }).end(); };
    const headers = req.headersDistinct;
    if (headers.origin || headers.host?.length !== 1 || headers.host[0] !== host) return reject(403);
    const auth = Buffer.from(headers.authorization?.[0] ?? '');
    if (headers.authorization?.length !== 1 || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return reject(401);
    }
    if (req.url !== '/mcp') return reject(404);
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reject(405);
    }
    if (headers['content-type']?.length !== 1 || !/^application\/json\s*(;|$)/i.test(headers['content-type'][0])) {
      return reject(415);
    }
    const version = req.headers['mcp-protocol-version'];
    if (version !== undefined && (typeof version !== 'string' || !versionPattern.test(version))) return reject(400);
    if (Number(req.headers['content-length']) > maxBodyBytes) return reject(413);

    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) return reject(413);
        chunks.push(chunk);
      }
    } catch {
      return res.destroy(); // Interrupted upload.
    }
    if (res.destroyed || !server.listening) return;
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return json(res, 400, rpcError(null, -32700, 'Parse error'));
    }
    await dispatch(body, call, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    config: {
      type: 'http', name: serverName, url: `http://${host}/mcp`,
      headers: [{ name: 'Authorization', value: bearer }],
    },
    close() {
      if (!server.listening) return;
      server.close();
      server.closeAllConnections();
    },
  };
}
