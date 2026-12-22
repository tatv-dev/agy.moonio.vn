import { useLayoutEffect, useRef, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { api } from '../lib/api';
import './CommitPushSkill.css';

export const commitPushSkill = {
  id: 'builtin:commit-push',
  slug: 'commit-push',
  name: 'Commit and push',
  description: 'Stage all project changes, write a commit message, and push immediately',
  source: 'built-in',
} as const;

export function isCommitPushCommand(text: string) {
  return text === '/commit-push' || text === '@commit-push';
}

type Result = { committed: boolean; pushed: boolean; message: string; subject?: string };
type State = { phase: 'running' } | { phase: 'result'; message: string; error: boolean; subject?: string };

export function useCommitPushSkill(scope: string, onChanged: () => void) {
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>();

  function cancel() {
    request.current?.abort();
    request.current = null;
    setState(undefined);
  }

  useLayoutEffect(() => {
    setState(undefined);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  async function run(getSessionId: (signal: AbortSignal) => Promise<string>, modelId?: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: 'running' });
    try {
      const id = await getSessionId(controller.signal);
      if (request.current !== controller) return;
      // Once submitted, the Git operation may finish even if the user navigates away.
      const result = await api<Result>(`/api/sessions/${encodeURIComponent(id)}/local-skills/commit-push`, {
        method: 'POST', body: JSON.stringify(modelId ? { modelId } : {}),
      });
      onChanged();
      if (request.current !== controller) return;
      setState({ phase: 'result', error: !result.pushed, message: result.message, subject: result.subject });
    } catch (err) {
      if (request.current === controller) {
        onChanged();
        setState({ phase: 'result', error: true, message: err instanceof Error ? err.message : 'Could not commit and push. Check Git status before retrying.' });
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return { state, run, cancel };
}

export function CommitPushSkill({ state, onDismiss }: { state: State; onDismiss: () => void }) {
  return <section className="commit-push-status" aria-label="Commit and push">
    <header><GitBranch size={15} aria-hidden="true" /><strong>Commit and push</strong></header>
    {state.phase === 'running' ? <p role="status">Staging, committing, and pushing…</p> : <>
      <p role={state.error ? 'alert' : 'status'}>{state.message}{state.subject && <> <code>{state.subject}</code></>}</p>
      <button type="button" className="ui-button" onClick={onDismiss}>Dismiss</button>
    </>}
  </section>;
}
