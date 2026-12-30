import { logAudit, type AuthUser } from '../auth/session.js';
import { getDb } from '../db/index.js';
import { canUserAccessProject } from '../projects/access.js';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { listApiWorkers, runApiWorker } from './api-workers.js';
import { listAgy, runAgy } from './agy-worker.js';
import { listCodex, runCodex } from './codex.js';
import { listOpenCodeModels, runOpenCode } from './opencode-worker.js';
import { DelegationTurn, orchestrationSchema } from './turn.js';
import type { WorkerModel } from './types.js';

export async function workerCatalog(user: AuthUser, root: string, projectId: string, selected?: string[]): Promise<WorkerModel[]> {
  const cwd = assertPathInAllowedRoots(root);
  // A disconnected provider must not hide the remaining providers.
  const needs = (prefix: string) => !selected || selected.some(id => id.startsWith(prefix + ':'));
  const lists = await Promise.allSettled([
    needs('agy') ? listAgy(user, cwd, projectId) : [],
    needs('codex') ? listCodex(user, cwd) : [],
    needs('external') || needs('local') ? listApiWorkers() : [],
    needs('opencode') ? listOpenCodeModels() : [],
  ]);
  return lists.flatMap(list => list.status === 'fulfilled' ? list.value : []);
}

const active = new Map<string, number>();
export function createDelegation(user: AuthUser, sessionId: string, projectId: string, root: string, mode: string,
  input: unknown, publish: ConstructorParameters<typeof DelegationTurn>[1]['publish']) {
  const config = orchestrationSchema.parse(input);
  const cwd = assertPathInAllowedRoots(root);
  if (isRestScriptsWorkspace(cwd) || !['acp', 'codex', 'external', 'opencode'].includes(mode)) throw new Error('Unsupported workspace.');
  const checkAccess = () => {
    // A queue may outlive the login, project grant or selected provider.
    const row = getDb().prepare(`SELECT p.root_path FROM agent_sessions a JOIN projects p ON p.id=a.project_id
      JOIN users u ON u.id=a.user_id JOIN sessions s ON s.user_id=u.id
      WHERE a.id=? AND a.project_id=? AND a.mode=? AND u.id=? AND u.is_active=1 AND u.role=?
      AND (u.role='admin' OR u.allow_chat=1) AND s.id=? AND s.expires_at>?`)
      .get(sessionId, projectId, mode, user.id, user.role, user.sessionId, Date.now()) as { root_path: string } | undefined;
    if (!row || assertPathInAllowedRoots(row.root_path) !== cwd || !canUserAccessProject(user, projectId)) {
      throw new Error('Delegation access expired.');
    }
  };
  checkAccess();
  return new DelegationTurn(config, {
    checkAccess, publish,
    catalog: () => workerCatalog(user, cwd, projectId, [...config.allowedModels, config.planner, config.executor, config.reviewer]
      .filter((id): id is string => Boolean(id))),
    run: async (model, task, signal, effort, onProgress) => {
      const count = active.get(user.id) ?? 0;
      if (count >= 3) throw new Error('Subagent limit reached.');
      active.set(user.id, count + 1);
      try {
        logAudit(user.id, 'orchestrator.delegate', `${sessionId}: ${model.provider} · ${model.name}`, null);
        const run = model.provider === 'acp'
          ? runAgy
          : model.provider === 'codex'
            ? runCodex
            : model.provider === 'opencode'
              ? runOpenCode
              : runApiWorker;
        return await run({ model, user, root: cwd, task, signal, sessionId, effort, onProgress });
      } finally {
        const left = (active.get(user.id) ?? 1) - 1;
        if (left > 0) active.set(user.id, left);
        else active.delete(user.id);
      }
    },
  });
}
