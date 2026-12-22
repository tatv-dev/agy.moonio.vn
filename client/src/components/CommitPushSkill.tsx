import { useLayoutEffect, useRef, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { api } from '../lib/api';
import './CommitPushSkill.css';

export const commitPushSkill = {
  id: 'builtin:commit-push',
  slug: 'commit-push',
  name: 'Commit and push',
  description: 'Preview a commit of staged changes and confirm before pushing',
  source: 'built-in',
} as const;

export function isCommitPushCommand(text: string) {
  return text === '/commit-push' || text === '@commit-push';
}

type Preview = {
  previewId: string;
  projectName: string;
  branch: string;
  upstream: string;
  stagedCount: number;
  message: string;
};

type Result = { committed: boolean; pushed: boolean; message: string };
type State = { phase: 'loading' | 'confirming' }
  | { phase: 'preview'; preview: Preview; path: string }
  | { phase: 'result'; message: string; error: boolean };

export function useCommitPushSkill(scope: string, onCommitted: () => void) {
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

  async function preview(getSessionId: (signal: AbortSignal) => Promise<string>, modelId?: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: 'loading' });
    try {
      const id = await getSessionId(controller.signal);
      if (request.current !== controller) return;
      const path = `/api/sessions/${encodeURIComponent(id)}/local-skills/commit-push`;
      const preview = await api<Preview>(`${path}/preview`, {
        method: 'POST', signal: controller.signal, body: JSON.stringify(modelId ? { modelId } : {}),
      });
      if (request.current === controller) setState({ phase: 'preview', preview, path });
    } catch (err) {
      if (request.current === controller) setState({ phase: 'result', error: true, message: err instanceof Error ? err.message : 'Could not prepare a commit preview.' });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  async function confirm() {
    if (state?.phase !== 'preview' || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: 'confirming' });
    try {
      // Once submitted, confirmation can finish even if the user navigates away.
      const result = await api<Result>(`${state.path}/confirm`, {
        method: 'POST', body: JSON.stringify({ previewId: state.preview.previewId }),
      });
      if (result.committed) onCommitted();
      if (request.current !== controller) return;
      const summary = result.committed
        ? (result.pushed ? 'Committed and pushed.' : 'Commit created, but push failed.')
        : 'No commit was created.';
      const detail = result.message?.trim();
      setState({ phase: 'result', error: !result.committed || !result.pushed, message: detail && detail !== summary ? `${summary} ${detail}` : summary });
    } catch (err) {
      if (request.current === controller) {
        const reason = err instanceof Error ? err.message : 'Could not confirm the commit and push.';
        setState({ phase: 'result', error: true, message: `${reason} Check Git status before trying again.` });
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return { state, preview, confirm, cancel };
}

export function CommitPushSkill({ state, onConfirm, onCancel }: {
  state: State;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <section className="commit-push-preview" aria-label="Commit and push">
    <header><GitBranch size={15} aria-hidden="true" /><strong>Commit and push</strong></header>
    {state.phase === 'preview' && <>
      <dl>
        <dt>Project</dt><dd>{state.preview.projectName}</dd>
        <dt>Branch</dt><dd>{state.preview.branch}</dd>
        <dt>Upstream</dt><dd>{state.preview.upstream}</dd>
        <dt>Staged files</dt><dd>{state.preview.stagedCount}</dd>
        <dt>Commit message</dt><dd>{state.preview.message}</dd>
      </dl>
      <div className="commit-push-actions">
        <button type="button" className="ui-button" onClick={onCancel}>Cancel</button>
        <button type="button" className="work-primary" onClick={onConfirm}>Commit and push</button>
      </div>
    </>}
    {state.phase === 'loading' && <>
      <p role="status">Preparing commit preview…</p>
      <button type="button" className="ui-button" onClick={onCancel}>Cancel</button>
    </>}
    {state.phase === 'confirming' && <p role="status">Committing and pushing…</p>}
    {state.phase === 'result' && <>
      <p role={state.error ? 'alert' : 'status'}>{state.message}</p>
      <button type="button" className="ui-button" onClick={onCancel}>Dismiss</button>
    </>}
  </section>;
}
