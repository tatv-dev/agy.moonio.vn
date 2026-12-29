import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Ban, CheckCircle2, ChevronRight, CircleAlert, Clock3, LoaderCircle, Network, Plus, ShieldCheck, X } from 'lucide-react';
import { api } from '../lib/api';
import type { ChatProvider } from '../lib/types';
import { SearchableSelect } from './ui/SearchableSelect';
import './ChatOrchestration.css';

type WorkerModel = { id: string; name: string; provider: ChatProvider; description?: string };
export type Orchestration = {
  mode: 'auto' | 'pipeline';
  planner?: string;
  executor?: string;
  reviewer?: string;
  allowExternal: boolean;
  maxParallel: number;
  allowedModels: string[];
};
export type Subagent = {
  id: string;
  name: string;
  task: string;
  role: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'queued';
  result?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
};

const providers = { acp: 'ACP', codex: 'Codex', external: 'External', local: 'Local' };
const defaults: Orchestration = { mode: 'auto', allowExternal: false, maxParallel: 2, allowedModels: [] };

export function OrchestrationDialog({ projectId, main, value, onApply, onClose }: {
  projectId: string;
  main: string;
  value?: Orchestration;
  onApply: (value?: Orchestration) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [draft, setDraft] = useState(value ?? defaults);
  const [models, setModels] = useState<WorkerModel[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    api<{ models: WorkerModel[] }>(`/api/projects/${encodeURIComponent(projectId)}/orchestration/models`, {
      cache: 'no-store', signal: request.signal,
    }).then(data => {
      if (!request.signal.aborted) setModels(data.models);
    }).catch(err => {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load worker models.');
    });
    return () => request.abort();
  }, [projectId, retry]);

  const auto = draft.mode === 'auto';
  const visible = (models ?? []).filter(m => draft.allowExternal || m.provider !== 'external');
  const options = visible.map(m => {
    const duplicate = visible.some(other => other.id !== m.id && other.name === m.name && other.provider === m.provider);
    return { value: m.id, label: `${m.name} · ${providers[m.provider]}${duplicate ? ` · ${m.id}` : ''}` };
  });
  const selected = new Map(options.map(o => [o.value, o.label]));
  const available = options.filter(o => !draft.allowedModels.includes(o.value));
  const roles = auto ? [draft.planner, ...draft.allowedModels] : [draft.planner, draft.executor, draft.reviewer];
  const unavailable = roles.some(id => id && !selected.has(id));
  const valid = !unavailable && (auto ? draft.allowedModels.length > 0 : Boolean(draft.executor));

  function toggleExternal(allowExternal: boolean) {
    if (allowExternal) { setDraft({ ...draft, allowExternal }); return; }
    const internal = new Set(models?.filter(m => m.provider !== 'external').map(m => m.id));
    const keep = (id?: string) => id && internal.has(id) ? id : undefined;
    setDraft({ ...draft, allowExternal, planner: keep(draft.planner), executor: keep(draft.executor),
      reviewer: keep(draft.reviewer), allowedModels: draft.allowedModels.filter(id => internal.has(id)) });
  }

  function apply() {
    if (!valid) return;
    const { mode, planner, executor, reviewer, allowExternal, maxParallel, allowedModels } = draft;
    onApply({ mode, planner, allowExternal, ...(auto
      ? { maxParallel, allowedModels }
      : { executor, reviewer, maxParallel: 1, allowedModels: [] }) });
  }

  function rolePicker(role: 'planner' | 'executor' | 'reviewer', label: string, fallback?: string) {
    return <div className="orch-field">
      <span>{label} <small>{fallback ? 'Optional' : 'Required'}</small></span>
      <SearchableSelect label={label} value={draft[role] ?? ''} options={options} width={336}
        allLabel={fallback} onChange={id => setDraft({ ...draft, [role]: id || undefined })} />
    </div>;
  }

  return <dialog ref={dialog} className="orch-dialog" aria-labelledby={heading} onCancel={onClose}>
    <header>
      <Network size={18} aria-hidden="true" />
      <strong id={heading}>AGY Orchestrator</strong>
      <button type="button" className="ui-button" aria-label="Close configuration" onClick={onClose}><X size={16} /></button>
    </header>
    <div className="orch-body">
      <p><strong>{main}</strong> stays in charge and writes the final answer. Isolated workers only suggest changes.</p>
      <div className="orch-segments" role="group" aria-label="Delegation mode">
        {(['auto', 'pipeline'] as const).map(mode => <button type="button" key={mode} aria-pressed={mode === draft.mode}
          onClick={() => setDraft({ ...draft, mode })}>{mode === 'auto' ? 'Auto' : 'Pipeline'}</button>)}
      </div>
      <p>{auto ? 'Choose a worker pool. Without a planner, the main ACP model delegates via MCP when supported. Otherwise the first worker handles routing.'
        : 'Run selected roles in order. Only the executor is required.'}</p>
      {error ? <p role="alert">{error} <button type="button" className="ui-button settings-secondary" onClick={() => setRetry(r => r + 1)}>Retry</button></p>
        : !models ? <p role="status">Loading worker models…</p> : <>
          {rolePicker('planner', 'Planner', auto ? 'Default routing' : 'Skip planning')}
          {auto ? <>
            <div className="orch-field">
              <span>Worker pool <small>{draft.allowedModels.length ? `${draft.allowedModels.length} selected` : 'Select at least one'}</small></span>
              {available.length > 0 && draft.allowedModels.length < 24 && <SearchableSelect label="Add worker model" icon={<Plus size={14} />} width={336}
                value="" options={available}
                onChange={id => { if (id) setDraft({ ...draft, allowedModels: [...draft.allowedModels, id] }); }} />}
              {draft.allowedModels.length > 0 && <div className="orch-pool">
                {draft.allowedModels.map(id => <button key={id} type="button" aria-label={`Remove ${selected.get(id) ?? id}`}
                  title={selected.get(id) ?? id} onClick={() => setDraft({ ...draft, allowedModels: draft.allowedModels.filter(item => item !== id) })}>
                  <span>{selected.get(id) ?? id}</span><X size={13} />
                </button>)}
              </div>}
            </div>
            <div className="orch-limit"><span>Max parallel workers</span>
              <div className="orch-segments" role="group" aria-label="Max parallel workers">
                {[1, 2, 3].map(n => <button type="button" key={n} aria-pressed={draft.maxParallel === n}
                  onClick={() => setDraft({ ...draft, maxParallel: n })}>{n}</button>)}
              </div>
            </div>
          </> : <>{rolePicker('executor', 'Executor')}{rolePicker('reviewer', 'Reviewer', 'Skip review')}</>}
          {!options.length && <p role="status">No {draft.allowExternal ? '' : 'non-external '}worker models available.</p>}
          {unavailable && <p role="alert">Remove or replace unavailable models before saving.</p>}
        </>}
      <div className="orch-consent">
        <label><input type="checkbox" checked={draft.allowExternal} disabled={!models} onChange={e => toggleExternal(e.target.checked)} />Allow external workers</label>
        <p><ShieldCheck size={15} aria-hidden="true" />Selected models, including the main model, may receive prompts, code and results. Calls may use quota. Switching chats or reloading resets this for new messages.</p>
      </div>
    </div>
    <footer>
      {value && <button type="button" className="ui-button settings-danger" onClick={() => onApply()}>Turn off</button>}
      <button type="button" className="ui-button" onClick={onClose}>Cancel</button>
      <button type="button" className="work-primary" disabled={!models || !valid} onClick={apply}>{value ? 'Save changes' : 'Enable'}</button>
    </footer>
  </dialog>;
}

const statusIcons = { queued: Clock3, running: LoaderCircle, cancelled: Ban, failed: CircleAlert, completed: CheckCircle2 };

export function SubagentCards({ items, onCancel }: { items: Subagent[]; onCancel: (id: string) => void }) {
  return <section className="orch-progress" aria-label="AGY Orchestrator progress">
    <strong><Network size={14} /> AGY Orchestrator</strong>
    {items.map(item => {
      const Icon = statusIcons[item.status];
      const active = item.status === 'queued' || item.status === 'running';
      return <article key={item.id} data-status={item.status}>
        <header>
          <strong title={item.name}>{item.name}</strong>
          <span role="status"><Icon size={13} />{item.status}</span>
          {active && <button type="button" className="ui-button" aria-label={`Cancel ${item.name}`} title="Cancel worker" onClick={() => onCancel(item.id)}><X size={14} /></button>}
        </header>
        <p><b>{item.role}</b>{item.finishedAt && ` · ${((item.finishedAt - item.startedAt) / 1000).toFixed(1)}s`} · {item.task.length > 180 ? `${item.task.slice(0, 180)}…` : item.task}</p>
        {item.task.length > 180 && <details><summary><ChevronRight size={13} />Full task</summary><pre>{item.task}</pre></details>}
        {item.error && <p role="alert">{item.error}</p>}
        {item.result && <details><summary><ChevronRight size={13} />Worker suggestion</summary><pre>{item.result}</pre></details>}
      </article>;
    })}
  </section>;
}
