import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, ChevronDown, FileCode2, History, Loader2, Minimize2, Play, ShieldCheck, Sparkles, X } from 'lucide-react';
import { api } from '../lib/api';
import './ChatSlashFeatures.css';

export interface SlashCommandDef {
  name: 'compact' | 'init' | 'learn' | 'verify' | 'plan' | 'btw' | 'rewind' | 'clear';
  args: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { name: 'compact', args: '[focus]', description: 'Summarize older turns to free context window' },
  { name: 'init', args: '', description: 'Analyze project and generate AGENTS.md / GEMINI.md / CLAUDE.md' },
  { name: 'learn', args: '[focus]', description: 'Extract reusable lessons from this session into AGENTS.md / GEMINI.md' },
  { name: 'verify', args: '[run]', description: 'Configure or run the project verification command (test/lint/build)' },
  { name: 'plan', args: '[task]', description: 'Switch to read-only Plan mode (no file edits)' },
  { name: 'btw', args: '<question>', description: 'Ask an ephemeral side question (not saved to history)' },
  { name: 'rewind', args: '', description: 'Rewind chat and optionally code to a turn checkpoint' },
  { name: 'clear', args: '', description: 'Start a new conversation' },
];

export interface ContextUsageInfo {
  usedTokens: number;
  contextWindowTokens: number;
  percent: number;
  activeMessageCount: number;
  hasCompactedSummary: boolean;
  compactedAt: number | null;
}

export interface CheckpointSummary {
  id: string;
  turnIndex: number;
  messageId: string;
  userPromptPreview: string;
  gitHeadSha: string | null;
  hasCodeSnapshot: boolean;
  createdAt: number;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export interface AutoCompactConfig {
  enabled: boolean;
  threshold: number;
}

export function clampAutoCompactThreshold(value: number): number {
  if (!Number.isFinite(value)) return 85;
  return Math.max(50, Math.min(95, Math.round(value)));
}

const AUTO_COMPACT_PRESETS = [70, 75, 80, 85, 90];

export function ContextUsageMeter({
  usage,
  compacting,
  disabled,
  autoCompact,
  onAutoCompactChange,
  onCompact,
}: {
  usage: ContextUsageInfo;
  compacting: boolean;
  disabled?: boolean;
  autoCompact: AutoCompactConfig;
  onAutoCompactChange: (next: AutoCompactConfig) => void;
  onCompact: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const tone = usage.percent >= 90 ? 'critical' : usage.percent >= 70 ? 'warn' : 'ok';
  const title = `Context window: ~${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(usage.contextWindowTokens)} tokens (${usage.percent}%).`;
  return (
    <div className="ctx-meter" ref={rootRef} data-tone={tone} title={title}>
      <span className="ctx-meter-bar" aria-hidden="true">
        <span className="ctx-meter-fill" style={{ width: `${Math.max(4, Math.min(100, usage.percent))}%` }} />
      </span>
      <span className="ctx-meter-label">{usage.percent}%</span>
      <button
        type="button"
        className="ctx-compact-btn"
        disabled={disabled || compacting || (usage.activeMessageCount === 0 && !usage.hasCompactedSummary)}
        onClick={onCompact}
        title="Compact session context (/compact)"
      >
        {compacting ? <Loader2 size={12} className="spin" /> : <Minimize2 size={12} />}
        <span>Compact</span>
      </button>
      <button
        type="button"
        className="ctx-auto-btn"
        data-enabled={autoCompact.enabled || undefined}
        aria-expanded={menuOpen}
        aria-label="Configure auto-compact"
        title={autoCompact.enabled ? `Auto-compact enabled at ${autoCompact.threshold}%` : 'Auto-compact disabled'}
        onClick={() => setMenuOpen((v) => !v)}
      >
        <span>{autoCompact.enabled ? `Auto ${autoCompact.threshold}%` : 'Auto off'}</span>
      </button>
      {menuOpen && (
        <div className="ctx-auto-popover" role="dialog" aria-label="Auto-compact settings">
          <div className="ctx-auto-row">
            <span>Auto-compact</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoCompact.enabled}
              className="ctx-auto-switch"
              onClick={() => onAutoCompactChange({ ...autoCompact, enabled: !autoCompact.enabled })}
            >
              <span className="ctx-auto-switch-knob" />
            </button>
          </div>
          <div className="ctx-auto-threshold">
            <div className="ctx-auto-threshold-head">
              <span>Threshold</span>
              <strong>{autoCompact.threshold}%</strong>
            </div>
            <input
              type="range"
              min={50}
              max={95}
              step={5}
              disabled={!autoCompact.enabled}
              value={autoCompact.threshold}
              aria-label="Auto-compact percentage threshold"
              onChange={(e) => onAutoCompactChange({ ...autoCompact, threshold: clampAutoCompactThreshold(Number(e.target.value)) })}
            />
            <div className="ctx-auto-presets">
              {AUTO_COMPACT_PRESETS.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  className="ctx-auto-preset"
                  data-active={autoCompact.threshold === pct || undefined}
                  disabled={!autoCompact.enabled}
                  onClick={() => onAutoCompactChange({ ...autoCompact, threshold: pct })}
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>
          <p className="ctx-auto-hint">
            Automatically summarizes older turns when context reaches {autoCompact.threshold}% after a turn completes.
          </p>
        </div>
      )}
    </div>
  );
}

export function BtwOverlayCard({
  question,
  answer,
  modelUsed,
  loading,
  error,
  onClose,
}: {
  question: string;
  answer: string;
  modelUsed?: string;
  loading: boolean;
  error?: string;
  onClose: () => void;
}) {
  return (
    <section className="btw-card" aria-label="Side question response">
      <header className="btw-card-header">
        <span className="btw-card-badge">
          <Sparkles size={13} />
          <strong>/btw</strong>
          {modelUsed && <small>{modelUsed}</small>}
        </span>
        <button type="button" className="ui-button btw-close-btn" aria-label="Close side question" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      <p className="btw-question">{question}</p>
      {loading && (
        <p className="btw-loading">
          <Loader2 size={14} className="spin" /> Thinking without modifying history…
        </p>
      )}
      {error && <p className="btw-error">{error}</p>}
      {!loading && !error && answer && <div className="btw-answer">{answer}</div>}
    </section>
  );
}

export function RewindDialog({
  sessionId,
  open,
  initialCheckpointId,
  onClose,
  onRewound,
}: {
  sessionId: string;
  open: boolean;
  initialCheckpointId?: string | null;
  onClose: () => void;
  onRewound: (result: { rewoundToTurn: number; deletedMessages: number; restoredFiles: boolean; contextUsage?: ContextUsageInfo }) => void;
}) {
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [restoreFiles, setRestoreFiles] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError('');
    setRestoreFiles(false);
    api<{ checkpoints: CheckpointSummary[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`, { cache: 'no-store' })
      .then((res) => {
        setCheckpoints(res.checkpoints);
        if (initialCheckpointId && res.checkpoints.some((c) => c.id === initialCheckpointId)) {
          setSelectedId(initialCheckpointId);
        } else if (res.checkpoints.length > 0) {
          setSelectedId(res.checkpoints[0].id);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load checkpoints'))
      .finally(() => setLoading(false));
  }, [open, sessionId, initialCheckpointId]);

  if (!open) return null;

  const selected = checkpoints.find((c) => c.id === selectedId);

  async function handleConfirm() {
    if (!selectedId || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await api<{
        rewoundToTurn: number;
        deletedMessages: number;
        restoredFiles: boolean;
        contextUsage?: ContextUsageInfo;
      }>(`/api/sessions/${encodeURIComponent(sessionId)}/rewind`, {
        method: 'POST',
        body: JSON.stringify({ checkpointId: selectedId, restoreFiles: Boolean(selected?.hasCodeSnapshot && restoreFiles) }),
      });
      onRewound(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rewind session');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="slash-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="slash-modal" role="dialog" aria-modal="true" aria-label="Rewind conversation" onClick={(e) => e.stopPropagation()}>
        <header className="slash-modal-header">
          <span className="slash-modal-title"><History size={16} /><strong>Rewind to Checkpoint</strong></span>
          <button type="button" className="ui-button" aria-label="Close rewind dialog" onClick={onClose}><X size={15} /></button>
        </header>
        <div className="slash-modal-body">
          {loading && <p className="slash-modal-muted"><Loader2 size={14} className="spin" /> Loading turn checkpoints…</p>}
          {error && <p className="slash-modal-error">{error}</p>}
          {!loading && checkpoints.length === 0 && (
            <p className="slash-modal-muted">No turn checkpoints recorded for this conversation yet.</p>
          )}
          {checkpoints.length > 0 && (
            <div className="rewind-list" role="radiogroup" aria-label="Turn checkpoints">
              {checkpoints.map((cp) => (
                <button
                  key={cp.id}
                  type="button"
                  role="radio"
                  aria-checked={cp.id === selectedId}
                  className="rewind-item"
                  data-selected={cp.id === selectedId || undefined}
                  onClick={() => setSelectedId(cp.id)}
                >
                  <div className="rewind-item-top">
                    <strong>Turn #{cp.turnIndex}</strong>
                    <span className="rewind-item-meta">
                      {cp.gitHeadSha && <code>{cp.gitHeadSha.slice(0, 7)}</code>}
                      {cp.hasCodeSnapshot && <span className="rewind-code-badge">Code + Chat</span>}
                      <span>{new Date(cp.createdAt).toLocaleTimeString()}</span>
                    </span>
                  </div>
                  <p className="rewind-item-preview">{cp.userPromptPreview || '(attachment turn)'}</p>
                </button>
              ))}
            </div>
          )}
          {selected?.hasCodeSnapshot && (
            <label className="rewind-checkbox">
              <input type="checkbox" checked={restoreFiles} onChange={(e) => setRestoreFiles(e.target.checked)} />
              <span>Also restore project files to this turn&apos;s git snapshot (preserves <code>.env</code> and gitignored files)</span>
            </label>
          )}
        </div>
        <footer className="slash-modal-footer">
          <button type="button" className="ui-button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            disabled={!selectedId || submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? 'Rewinding…' : 'Rewind'}
          </button>
        </footer>
      </div>
    </div>
  );
}

type InitTarget = 'AGENTS.md' | 'GEMINI.md' | 'CLAUDE.md';

export function InitProjectDialog({
  projectId,
  projectName,
  open,
  onClose,
  onSaved,
}: {
  projectId: string;
  projectName: string;
  open: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [targetFile, setTargetFile] = useState<InitTarget>('AGENTS.md');
  const [content, setContent] = useState('');
  const [stack, setStack] = useState<string[]>([]);
  const [existing, setExisting] = useState<InitTarget[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError('');
    api<{
      detectedStack: string[];
      existingGuides: InitTarget[];
      suggestedTarget: InitTarget;
      draftContent: string;
    }>(`/api/projects/${encodeURIComponent(projectId)}/init-guide`, {
      method: 'POST',
      body: JSON.stringify({ action: 'scan' }),
    })
      .then((res) => {
        setStack(res.detectedStack);
        setExisting(res.existingGuides);
        setTargetFile(res.suggestedTarget);
        setContent(res.draftContent);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to scan project'))
      .finally(() => setLoading(false));
  }, [open, projectId]);

  if (!open) return null;

  async function handleSave() {
    if (!content.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await api<{ targetFile: InitTarget; bytes: number }>(
        `/api/projects/${encodeURIComponent(projectId)}/init-guide`,
        {
          method: 'POST',
          body: JSON.stringify({ action: 'write', targetFile, content }),
        },
      );
      onSaved(`Saved ${res.targetFile} (${res.bytes} bytes) in ${projectName}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save guide');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="slash-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="slash-modal slash-modal-wide" role="dialog" aria-modal="true" aria-label="Initialize project agent guide" onClick={(e) => e.stopPropagation()}>
        <header className="slash-modal-header">
          <span className="slash-modal-title"><FileCode2 size={16} /><strong>Initialize Project Guide (/init)</strong></span>
          <button type="button" className="ui-button" aria-label="Close init dialog" onClick={onClose}><X size={15} /></button>
        </header>
        <div className="slash-modal-body">
          {loading && <p className="slash-modal-muted"><Loader2 size={14} className="spin" /> Scanning {projectName}…</p>}
          {error && <p className="slash-modal-error">{error}</p>}
          {!loading && (
            <>
              <div className="init-meta-row">
                <label className="init-target-label">
                  <span>Target file</span>
                  <span className="init-select-wrap">
                    <select
                      value={targetFile}
                      onChange={(e) => setTargetFile(e.target.value as InitTarget)}
                      className="init-select"
                    >
                      <option value="AGENTS.md">AGENTS.md</option>
                      <option value="GEMINI.md">GEMINI.md</option>
                      <option value="CLAUDE.md">CLAUDE.md</option>
                    </select>
                    <ChevronDown size={15} className="init-select-chevron" aria-hidden="true" />
                  </span>
                </label>
                {stack.length > 0 && (
                  <div className="init-stack-chips">
                    {stack.map((s) => <span key={s} className="init-stack-chip">{s}</span>)}
                  </div>
                )}
              </div>
              {existing.includes(targetFile) && (
                <p className="slash-modal-muted">Note: <code>{targetFile}</code> already exists and will be overwritten.</p>
              )}
              <textarea
                className="init-editor"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={14}
                aria-label="Generated project guide content"
              />
            </>
          )}
        </div>
        <footer className="slash-modal-footer">
          <button type="button" className="ui-button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            disabled={loading || saving || !content.trim()}
            onClick={() => void handleSave()}
          >
            <Check size={14} /> {saving ? 'Saving…' : `Write ${targetFile}`}
          </button>
        </footer>
      </div>
    </div>
  );
}

export function LearnDialog({
  sessionId,
  projectName,
  open,
  initialFocus,
  onClose,
  onSaved,
}: {
  sessionId: string;
  projectName: string;
  open: boolean;
  initialFocus?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [targetFile, setTargetFile] = useState<InitTarget>('AGENTS.md');
  const [content, setContent] = useState('');
  const [existing, setExisting] = useState<InitTarget[]>([]);
  const [modelUsed, setModelUsed] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError('');
    api<{
      targetFile: InitTarget;
      existingGuides: InitTarget[];
      suggestedLesson: string;
      modelUsed: string;
    }>(`/api/sessions/${encodeURIComponent(sessionId)}/learn`, {
      method: 'POST',
      body: JSON.stringify({ action: 'extract', ...(initialFocus ? { focus: initialFocus } : {}) }),
    })
      .then((res) => {
        setTargetFile(res.targetFile);
        setExisting(res.existingGuides);
        setContent(res.suggestedLesson);
        setModelUsed(res.modelUsed);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to extract lessons'))
      .finally(() => setLoading(false));
  }, [open, sessionId, initialFocus]);

  if (!open) return null;

  async function handleSave() {
    if (!content.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await api<{ targetFile: InitTarget; bytes: number; appended: boolean }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/learn`,
        {
          method: 'POST',
          body: JSON.stringify({ action: 'save', targetFile, content }),
        },
      );
      onSaved(
        `${res.appended ? 'Appended lessons to' : 'Created'} ${res.targetFile} (${res.bytes} bytes) in ${projectName}.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save lessons');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="slash-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="slash-modal slash-modal-wide" role="dialog" aria-modal="true" aria-label="Save learned conventions" onClick={(e) => e.stopPropagation()}>
        <header className="slash-modal-header">
          <span className="slash-modal-title"><BookOpen size={16} /><strong>Learn Session Conventions (/learn)</strong></span>
          <button type="button" className="ui-button" aria-label="Close learn dialog" onClick={onClose}><X size={15} /></button>
        </header>
        <div className="slash-modal-body">
          {loading && <p className="slash-modal-muted"><Loader2 size={14} className="spin" /> Extracting reusable conventions…</p>}
          {error && <p className="slash-modal-error">{error}</p>}
          {!loading && (
            <>
              <div className="init-meta-row">
                <label className="init-target-label">
                  <span>Target file</span>
                  <span className="init-select-wrap">
                    <select
                      value={targetFile}
                      onChange={(e) => setTargetFile(e.target.value as InitTarget)}
                      className="init-select"
                    >
                      <option value="AGENTS.md">AGENTS.md</option>
                      <option value="GEMINI.md">GEMINI.md</option>
                      <option value="CLAUDE.md">CLAUDE.md</option>
                    </select>
                    <ChevronDown size={15} className="init-select-chevron" aria-hidden="true" />
                  </span>
                </label>
                {modelUsed && <span className="slash-modal-muted">Source: {modelUsed}</span>}
              </div>
              <p className="slash-modal-muted">
                {existing.includes(targetFile)
                  ? <>Appends under <code>## Learned Conventions</code> in <code>{targetFile}</code>.</>
                  : <>Creates <code>{targetFile}</code> with a <code>## Learned Conventions</code> section.</>}
              </p>
              <textarea
                className="init-editor"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={12}
                aria-label="Extracted session lessons"
              />
            </>
          )}
        </div>
        <footer className="slash-modal-footer">
          <button type="button" className="ui-button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            disabled={loading || saving || !content.trim()}
            onClick={() => void handleSave()}
          >
            <Check size={14} /> {saving ? 'Saving…' : `Save to ${targetFile}`}
          </button>
        </footer>
      </div>
    </div>
  );
}

export function VerifyHookDialog({
  projectId,
  projectName,
  initialCommand,
  initialAutoVerify,
  autoRunOnOpen,
  open,
  onClose,
  onSaved,
}: {
  projectId: string;
  projectName: string;
  initialCommand: string;
  initialAutoVerify: boolean;
  autoRunOnOpen?: boolean;
  open: boolean;
  onClose: () => void;
  onSaved: (next: { verifyCommand: string; autoVerify: boolean }, notice: string) => void;
}) {
  const [command, setCommand] = useState(initialCommand);
  const [autoVerify, setAutoVerify] = useState(initialAutoVerify);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [runResult, setRunResult] = useState<{
    ok: boolean;
    command: string;
    exitCode: number;
    output: string;
    durationMs: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setCommand(initialCommand);
    setAutoVerify(initialAutoVerify);
    setError('');
    setRunResult(null);
    if (autoRunOnOpen && initialCommand.trim()) {
      void runVerify(initialCommand);
    }
  }, [open, projectId, initialCommand, initialAutoVerify, autoRunOnOpen]);

  if (!open) return null;

  async function runVerify(cmdOverride?: string) {
    const cmd = (cmdOverride ?? command).trim();
    if (!cmd || running) return;
    setRunning(true);
    setError('');
    try {
      const res = await api<{
        ok: boolean;
        command: string;
        exitCode: number;
        output: string;
        durationMs: number;
      }>(`/api/projects/${encodeURIComponent(projectId)}/verify-run`, {
        method: 'POST',
        body: JSON.stringify({ command: cmd }),
      });
      setRunResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setRunning(false);
    }
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await api<{ verifyCommand: string; autoVerify: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/verify-hook`,
        {
          method: 'PATCH',
          body: JSON.stringify({ verifyCommand: command.trim(), autoVerify }),
        },
      );
      onSaved(
        res,
        res.verifyCommand
          ? `Verification hook saved for ${projectName} (${res.autoVerify ? 'auto-verify ON' : 'manual'}).`
          : `Cleared verification hook for ${projectName}.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save verification hook');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="slash-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="slash-modal slash-modal-wide" role="dialog" aria-modal="true" aria-label="Project verification hook" onClick={(e) => e.stopPropagation()}>
        <header className="slash-modal-header">
          <span className="slash-modal-title"><ShieldCheck size={16} /><strong>Verification Hook (/verify)</strong></span>
          <button type="button" className="ui-button" aria-label="Close verify dialog" onClick={onClose}><X size={15} /></button>
        </header>
        <div className="slash-modal-body">
          <label className="verify-field">
            <span>Verification command (test / lint / build)</span>
            <input
              type="text"
              className="verify-input"
              placeholder="e.g. npm test && npm run build"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label className="verify-toggle-row">
            <input type="checkbox" checked={autoVerify} onChange={(e) => setAutoVerify(e.target.checked)} />
            <span>Auto-run after External AI edits files (feeds failures back up to 2 retries)</span>
          </label>
          {error && <p className="slash-modal-error">{error}</p>}
          {runResult && (
            <div className="verify-output" data-ok={runResult.ok || undefined}>
              <div className="verify-output-head">
                <strong>{runResult.ok ? 'Passed' : `Failed (exit ${runResult.exitCode})`}</strong>
                <span>{runResult.durationMs}ms</span>
              </div>
              {runResult.output && <pre>{runResult.output}</pre>}
            </div>
          )}
        </div>
        <footer className="slash-modal-footer">
          <button
            type="button"
            className="ui-button"
            disabled={running || !command.trim()}
            onClick={() => void runVerify()}
          >
            {running ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
            <span>{running ? 'Running…' : 'Run now'}</span>
          </button>
          <button type="button" className="ui-button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            <Check size={14} /> {saving ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </div>
    </div>
  );
}
