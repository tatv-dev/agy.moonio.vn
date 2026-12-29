import type { AuthUser } from '../auth/session.js';
import { availableProfiles, resolveProfile } from '../codex/profiles.js';
import { codexFor } from '../codex/provider.js';
import { object, type CodexRpc, type RpcObject } from '../codex/rpc.js';
import { assertPathInProject } from '../projects/fs-safe.js';
import { wrapRestAiPrompt } from '../rest-client/ai-policy.js';
import type { WorkerContext, WorkerModel } from './types.js';

const workerId = (profile: string, model: string) => `codex:${profile}:${model}`;

export async function listCodex(user: AuthUser, root: string): Promise<WorkerModel[]> {
  assertPathInProject(root, '.');
  const catalogs = await Promise.all(availableProfiles(user).map(async profile => {
    try {
      const models = await codexFor(profile.id).workerAccess(user.id).list();
      return models.map((model): WorkerModel => ({
        id: workerId(profile.id, model.id), name: `${model.name} (${profile.name})`,
        provider: 'codex', profileId: profile.id, modelId: model.id,
        ...(model.efforts.length ? { efforts: model.efforts } : {}),
        ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
      }));
    } catch { return []; } // One unavailable account must not hide other profiles.
  }));
  // A grant can be revoked while the other catalogs are still pending.
  const allowed = new Set(availableProfiles(user).map(p => p.id));
  return catalogs.flat().filter(model => model.profileId && allowed.has(model.profileId));
}

// The RPC response and its notifications may arrive in the same stdout chunk.
// Buffer early messages until turn/start confirms the turn ID.
function collectTurn(child: CodexRpc, params: RpcObject): Promise<string> {
  return new Promise((resolve, reject) => {
    const early: [string, RpcObject][] = [];
    const messages = new Map<string, string>();
    let remaining = 256_000;
    let turnId: string | undefined;
    const fail = () => reject(new Error('Codex turn failed.'));
    function notify(method: string, event: RpcObject) {
      if (event.threadId !== params.threadId) return;
      if (!turnId) {
        if (early.length >= 256) return fail();
        early.push([method, event]);
        return;
      }
      const turn = object(event.turn);
      if ((event.turnId ?? turn.id) !== turnId) return;
      const item = object(event.item);
      if (method === 'item/agentMessage/delta' && typeof event.itemId === 'string' && typeof event.delta === 'string' && remaining > 0) {
        const text = event.delta.slice(0, remaining);
        messages.set(event.itemId, (messages.get(event.itemId) ?? '') + text);
        remaining -= text.length;
      } else if (method === 'item/completed' && item.type === 'agentMessage' && typeof item.id === 'string' &&
          typeof item.text === 'string' && !messages.has(item.id) && remaining > 0) {
        const text = item.text.slice(0, remaining);
        messages.set(item.id, text);
        remaining -= text.length;
      } else if (method === 'turn/completed') {
        const text = [...messages.values()].join('\n\n').trim();
        if (turn.status !== 'completed' || !text) return fail();
        resolve(text);
      }
    }
    child.once('stopped', fail);
    child.on('notification', notify);
    child.call('turn/start', params).then(result => {
      const id = object(result.turn).id;
      if (typeof id !== 'string' || !id) return fail();
      turnId = id;
      for (const [method, event] of early) notify(method, event);
      early.length = 0;
    }, fail);
  });
}

export async function runCodex({ user, root, model, task, signal, effort }: WorkerContext): Promise<string> {
  signal.throwIfAborted();
  const { profileId, modelId } = model;
  if (model.provider !== 'codex' || !profileId || model.id !== workerId(profileId, modelId) ||
      resolveProfile(user, profileId) !== profileId) throw new Error('Invalid Codex worker.');
  const cwd = assertPathInProject(root, '.');
  try {
    const worker = codexFor(profileId).workerAccess(user.id).open();
    const { child } = worker;
    // Kill only this job, including during initialization or before a turn ID exists.
    const stop = () => child.stop();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, 8 * 60_000);
    timer.unref();
    try {
      await child.ready;
      const liveModel = (await worker.models()).find(m => m.id === modelId);
      if (!liveModel) throw new Error('Model unavailable.');
      if (effort && !liveModel.efforts.some(e => e.id === effort)) throw new Error('Invalid reasoning effort.');
      const common = { cwd, model: modelId, approvalPolicy: 'never' };
      const started = await child.call('thread/start', {
        ...common, ephemeral: true, sandbox: 'read-only',
        config: {
          mcp_servers: {}, web_search: 'disabled', project_doc_max_bytes: 0,
          features: { apps: false, plugins: false, multi_agent: false, memories: false, hooks: false, js_repl: false },
        },
        developerInstructions: 'Read-only project analysis only. Never modify files, request approvals or disclose secrets.',
      });
      const thread = object(started.thread);
      const threadId = thread.id;
      const sandbox = object(started.sandbox);
      if (typeof threadId !== 'string' || !threadId || thread.ephemeral === false ||
          (started.cwd !== undefined && started.cwd !== cwd) ||
          (started.approvalPolicy !== undefined && started.approvalPolicy !== 'never') ||
          (started.sandbox !== undefined && (sandbox.type !== 'readOnly' || sandbox.networkAccess === true))) {
        throw new Error('Invalid Codex thread.');
      }
      // Refuse configured MCP integrations when the CLI exposes mcpServerStatus/list.
      try {
        const servers = await child.call('mcpServerStatus/list', {});
        if (!Array.isArray(servers.data) || servers.data.length || servers.nextCursor) throw new Error('Unsafe Codex tools.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!/method not found|-32601|unknown method/i.test(msg)) throw err;
      }
      await worker.verify();
      signal.throwIfAborted();
      if (assertPathInProject(root, '.') !== cwd) throw new Error('Project changed.');
      const access = { type: 'restricted', includePlatformDefaults: true, readableRoots: [cwd] };
      const response = await collectTurn(child, {
        ...common, threadId,
        ...(effort ? { effort } : {}),
        sandboxPolicy: { type: 'readOnly', networkAccess: false, access, readOnlyAccess: access },
        input: [{ type: 'text', text: wrapRestAiPrompt(cwd, task), text_elements: [] }],
      });
      await worker.verify();
      signal.throwIfAborted();
      return response;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      stop();
    }
  } catch (err) {
    signal.throwIfAborted();
    console.warn(`[Orchestrator] Codex worker failed: ${err instanceof Error ? err.message : String(err)}`);
    throw new Error('Codex worker unavailable or failed.');
  }
}
