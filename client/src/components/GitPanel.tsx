import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  FileDiff,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  Undo2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { GitCommit, GitStatusResult, Project } from '../lib/types';
import type { RequestConfirm } from './WorkspaceConfirm';
import './git-history.css';

interface GitPanelProps {
  project: Project | null;
  refreshTrigger?: number;
  onStatusChange: (projectId: string, status: GitStatusResult) => void;
  onOpenDiff: (path: string, original: string, modified: string, context?: string) => void;
  requestConfirm: RequestConfirm;
}

export function GitPanel({ project, refreshTrigger = 0, onStatusChange, onOpenDiff, requestConfirm }: GitPanelProps) {
  const [status, setLocalStatus] = useState<GitStatusResult | null>(null);
  const setStatus = useCallback((next: GitStatusResult) => {
    setLocalStatus(next);
    if (project?.id) onStatusChange(project.id, next);
  }, [project?.id, onStatusChange]);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [view, setView] = useState<'changes' | 'history'>('changes');
  const [commitMsg, setCommitMsg] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const projectIdRef = useRef(project?.id);
  projectIdRef.current = project?.id;
  const inFlightRef = useRef(false);

  const refresh = useCallback(async (silent = false) => {
    const id = projectIdRef.current;
    if (!id || (silent && inFlightRef.current)) return;
    inFlightRef.current = true;
    if (!silent) setError('');
    try {
      const s = await api<GitStatusResult>(`/api/projects/${id}/git/status`, { cache: 'no-store' });
      if (projectIdRef.current !== id) return;
      setStatus(s);
      if (s.isRepo) {
        const [b, l] = await Promise.all([
          api<{ branches: string[] }>(`/api/projects/${id}/git/branches`, { cache: 'no-store' }),
          api<{ commits: GitCommit[] }>(`/api/projects/${id}/git/log?limit=15`, { cache: 'no-store' }),
        ]);
        if (projectIdRef.current !== id) return;
        setBranches(b.branches);
        setCommits(l.commits);
      } else {
        setBranches([]);
        setCommits([]);
      }
    } catch (err) {
      if (projectIdRef.current === id && !silent) {
        setError(err instanceof ApiError ? err.message : 'Failed to load git status');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [setStatus]);

  useEffect(() => {
    setLocalStatus(null);
    setBranches([]);
    setCommits([]);
    setOutput('');
    setError('');
    if (project?.id) void refresh(false);
  }, [project?.id, refresh]);

  useEffect(() => {
    if (!project?.id || !refreshTrigger) return;
    void refresh(true);
  }, [project?.id, refreshTrigger, refresh]);

  useEffect(() => {
    if (!project?.id) return;
    const poll = () => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    const timer = window.setInterval(poll, 5000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [project?.id, refresh]);

  async function runAction(fn: () => Promise<unknown>) {
    setLoading(true);
    setError('');
    setOutput('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Git action failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleViewDiff(filePath: string, staged: boolean) {
    if (!project) return;
    try {
      const diff = await api<{ original: string; modified: string }>(
        `/api/projects/${project.id}/git/diff?path=${encodeURIComponent(filePath)}&staged=${staged}`,
      );
      onOpenDiff(filePath, diff.original, diff.modified);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cannot load diff');
    }
  }

  if (!project) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }}>
        Select a project to manage Git.
      </div>
    );
  }

  if (status === null && !error) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }} role="status">
        Checking Git repository…
      </div>
    );
  }

  if (status && !status.isRepo) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }}>
        {status.error ? (
          <p style={{ color: 'var(--danger)' }}>{status.error}</p>
        ) : (
          <p>This folder is not a Git repository.</p>
        )}
      </div>
    );
  }

  const stagedFiles = status?.files.filter((f) => f.staged) ?? [];
  const unstagedFiles = status?.files.filter((f) => f.unstaged) ?? [];

  return (
    <div className="h-full min-h-0 overflow-y-auto" style={{ backgroundColor: 'var(--surface)' }}>
      <div className="git-history-switch" role="group" aria-label="Source control view">
        <button type="button" aria-pressed={view === 'changes'} onClick={() => setView('changes')}>Changes</button>
        <button type="button" aria-pressed={view === 'history'} onClick={() => setView('history')}>History</button>
      </div>

      <div hidden={view !== 'changes'}>
      {/* Header Controls */}
      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <GitBranch size={14} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <select
              value={status?.branch ?? ''}
              disabled={loading}
              onChange={(e) =>
                runAction(async () => {
                  const s = await api<GitStatusResult>(`/api/projects/${project.id}/git/checkout`, {
                    method: 'POST',
                    body: JSON.stringify({ branch: e.target.value }),
                  });
                  setStatus(s);
                  await refresh();
                })
              }
              className="text-xs font-mono px-2 py-1 border outline-none flex-1 min-w-0"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
            >
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowNewBranch((v) => !v)}
              className="p-1.5 border cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
              title="New branch"
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                runAction(async () => {
                  const res = await api<{ output: string; status: GitStatusResult }>(
                    `/api/projects/${project.id}/git/pull`,
                    { method: 'POST' },
                  );
                  setStatus(res.status);
                  setOutput(res.output || 'Pulled.');
                })
              }
              className="px-2 py-1 border text-xs flex items-center gap-1 cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              title="Git pull"
            >
              <ArrowDown size={12} />
              {status && status.behind > 0 && <span className="font-mono text-[10px]">{status.behind}</span>}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                runAction(async () => {
                  const res = await api<{ output: string; status: GitStatusResult }>(
                    `/api/projects/${project.id}/git/push`,
                    { method: 'POST' },
                  );
                  setStatus(res.status);
                  setOutput(res.output || 'Pushed.');
                })
              }
              className="px-2 py-1 border text-xs flex items-center gap-1 cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              title="Git push"
            >
              <ArrowUp size={12} />
              {status && status.ahead > 0 && <span className="font-mono text-[10px]">{status.ahead}</span>}
            </button>
          </div>
        </div>

        {showNewBranch && (
          <div className="flex gap-1.5">
            <input
              type="text"
              placeholder="feature/new-branch"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              className="flex-1 px-2 py-1 border text-xs font-mono outline-none"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
            />
            <button
              type="button"
              disabled={!newBranch.trim() || loading}
              onClick={() =>
                runAction(async () => {
                  await api(`/api/projects/${project.id}/git/checkout`, {
                    method: 'POST',
                    body: JSON.stringify({ branch: newBranch.trim(), create: true }),
                  });
                  setNewBranch('');
                  setShowNewBranch(false);
                  await refresh();
                })
              }
              className="px-2.5 py-1 text-xs font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              Create
            </button>
          </div>
        )}
      </div>

      {/* Commit Box */}
      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--border)' }}>
        <textarea
          rows={2}
          placeholder="Commit message..."
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          className="w-full px-2.5 py-1.5 border text-xs font-mono outline-none resize-none"
          style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={loading || !commitMsg.trim() || stagedFiles.length === 0}
            onClick={() =>
              runAction(async () => {
                const res = await api<{ output: string; status: GitStatusResult }>(
                  `/api/projects/${project.id}/git/commit`,
                  {
                    method: 'POST',
                    body: JSON.stringify({ message: commitMsg }),
                  },
                );
                setCommitMsg('');
                setStatus(res.status);
                setOutput('Committed.');
                await refresh();
              })
            }
            className="flex-1 py-1.5 px-3 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            <Check size={13} />
            <span>Commit ({stagedFiles.length})</span>
          </button>
          <button
            type="button"
            disabled={loading || unstagedFiles.length === 0}
            onClick={() =>
              runAction(async () => {
                const s = await api<GitStatusResult>(`/api/projects/${project.id}/git/stage`, {
                  method: 'POST',
                  body: JSON.stringify({}),
                });
                setStatus(s);
              })
            }
            className="px-2.5 py-1.5 border text-xs cursor-pointer disabled:opacity-40"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            Stage All
          </button>
        </div>

        {error && (
          <div className="text-[11px]" style={{ color: 'var(--danger)' }}>
            {error}
          </div>
        )}
        {output && (
          <div className="text-[11px] font-mono" style={{ color: 'var(--success)' }}>
            {output}
          </div>
        )}
      </div>

      {/* Changed Files */}
      <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
        <div className="p-2.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            Staged ({stagedFiles.length})
          </div>
          {stagedFiles.map((f) => (
            <div
              key={`staged-${f.path}`}
              className="flex items-center justify-between gap-2 py-1 px-1.5 text-xs font-mono hover:opacity-90"
            >
              <button
                type="button"
                onClick={() => handleViewDiff(f.path, true)}
                className="truncate text-left flex-1 cursor-pointer"
                style={{ color: 'var(--success)' }}
              >
                [{f.indexStatus}] {f.path}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(async () => {
                    const s = await api<GitStatusResult>(`/api/projects/${project.id}/git/unstage`, {
                      method: 'POST',
                      body: JSON.stringify({ paths: [f.path] }),
                    });
                    setStatus(s);
                  })
                }
                className="p-1 cursor-pointer"
                style={{ color: 'var(--muted)' }}
                title="Unstage"
              >
                <Minus size={12} />
              </button>
            </div>
          ))}
        </div>

        <div className="p-2.5 space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            Changes ({unstagedFiles.length})
          </div>
          {unstagedFiles.map((f) => (
            <div
              key={`unstaged-${f.path}`}
              className="flex items-center justify-between gap-2 py-1 px-1.5 text-xs font-mono"
            >
              <button
                type="button"
                onClick={() => handleViewDiff(f.path, false)}
                className="truncate text-left flex-1 cursor-pointer"
                style={{ color: f.untracked ? 'var(--accent)' : 'var(--warning)' }}
              >
                [{f.untracked ? 'U' : f.workTreeStatus}] {f.path}
              </button>
              <div className="flex items-center gap-1 shrink-0">
                {!f.untracked && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => requestConfirm({ message: `Discard changes in ${f.path}?`, label: 'Discard changes', run: () => {
                      void runAction(async () => {
                        const s = await api<GitStatusResult>(
                          `/api/projects/${project.id}/git/discard`,
                          { method: 'POST', body: JSON.stringify({ paths: [f.path] }) },
                        );
                        setStatus(s);
                      });
                    } })}
                    className="p-1 cursor-pointer"
                    style={{ color: 'var(--danger)' }}
                    title="Discard changes"
                  >
                    <Undo2 size={12} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    runAction(async () => {
                      const s = await api<GitStatusResult>(`/api/projects/${project.id}/git/stage`, {
                        method: 'POST',
                        body: JSON.stringify({ paths: [f.path] }),
                      });
                      setStatus(s);
                    })
                  }
                  className="p-1 cursor-pointer"
                  style={{ color: 'var(--muted)' }}
                  title="Stage file"
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>

      </div>
      </div>

      {view === 'history' && (
        <div className="p-2.5 space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
            <GitCommitHorizontal size={12} />
            <span>Recent Commits</span>
          </div>
          {!commits.length && <p className="git-history-note text-xs">No recent commits.</p>}
          <GitHistory key={project.id} projectId={project.id} commits={commits} onOpenDiff={onOpenDiff} />
        </div>
      )}
    </div>
  );
}

interface HistoryFile {
  path: string;
  previousPath?: string;
  status: string;
  oldMode: string;
  newMode: string;
}

interface CommitDetails {
  parent: string | null;
  files: HistoryFile[];
  omitted: boolean;
  truncated: boolean;
}

interface HistoricalDiff {
  original: string;
  modified: string;
  binary: boolean;
  tooLarge: boolean;
}

interface HistoryTreeNode {
  folders: Map<string, HistoryTreeNode>;
  files: HistoryFile[];
}

function historyTree(files: HistoryFile[]) {
  const root: HistoryTreeNode = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const directory of file.path.split('/').slice(0, -1)) {
      let child = node.folders.get(directory);
      if (!child) {
        child = { folders: new Map(), files: [] };
        node.folders.set(directory, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

const changeLabels: Record<string, string> = { A: 'Added', D: 'Deleted', M: 'Modified', R: 'Renamed', C: 'Copied', T: 'Type changed' };

function HistoryTree({ node, busyPath, onOpen }: {
  node: HistoryTreeNode;
  busyPath: string | null;
  onOpen: (file: HistoryFile) => void;
}) {
  return (
    <ul className="git-history-tree">
      {[...node.folders].map(([name, child]) => (
        <li key={`dir:${name}`}>
          <details>
            <summary className="git-history-folder" title={name}>
              <ChevronRight data-chevron size={12} /> <Folder size={13} />
              <span className="git-history-name">{name}</span>
            </summary>
            <HistoryTree node={child} busyPath={busyPath} onOpen={onOpen} />
          </details>
        </li>
      ))}
      {node.files.map(file => {
        const label = `${changeLabels[file.status] ?? file.status}: ${file.previousPath ? `${file.previousPath} → ` : ''}${file.path}`;
        return (
          <li key={`file:${file.path}`}>
            <button type="button" className="git-history-file" title={label} aria-label={label}
              aria-busy={file.path === busyPath} disabled={file.path === busyPath} onClick={() => onOpen(file)}>
              <FileDiff size={13} />
              <span className="git-history-name">{file.path.split('/').at(-1)}</span>
              <span className="git-history-file-status" data-status={file.status} aria-hidden="true">{file.status}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function GitHistory({ projectId, commits, onOpenDiff }: {
  projectId: string;
  commits: GitCommit[];
  onOpenDiff: GitPanelProps['onOpenDiff'];
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [error, setError] = useState('');
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const diffRequest = useRef<AbortController | null>(null);
  const activeDiffHandler = useRef(onOpenDiff);
  const detailsId = useId();
  const rootUrl = `/api/projects/${projectId}/git/commits`;

  useEffect(() => { activeDiffHandler.current = onOpenDiff; }, [onOpenDiff]);
  useEffect(() => () => {
    historyRequest.current?.abort();
    diffRequest.current?.abort();
  }, []);
  useEffect(() => {
    if (selected && !commits.some(commit => commit.hash === selected)) {
      historyRequest.current?.abort();
      diffRequest.current?.abort();
      setSelected(null);
      setDetails(null);
      setError('');
      setBusyPath(null);
    }
  }, [commits, selected]);

  async function selectCommit(commit: GitCommit) {
    historyRequest.current?.abort();
    diffRequest.current?.abort();
    setBusyPath(null);
    setDetails(null);
    setError('');
    if (commit.hash === selected) {
      setSelected(null);
      return;
    }
    setSelected(commit.hash);
    const request = new AbortController();
    historyRequest.current = request;
    try {
      const result = await api<CommitDetails>(`${rootUrl}/${commit.hash}`, { signal: request.signal });
      if (!request.signal.aborted) setDetails(result);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof ApiError ? err.message : 'Cannot load commit changes');
    }
  }

  async function viewDiff(commit: GitCommit, file: HistoryFile) {
    diffRequest.current?.abort();
    const request = new AbortController();
    diffRequest.current = request;
    setBusyPath(file.path);
    setError('');
    try {
      const query = new URLSearchParams({ path: file.path });
      const result = await api<HistoricalDiff>(`${rootUrl}/${commit.hash}/diff?${query}`, { signal: request.signal });
      if (request.signal.aborted) return;
      const comparison = details?.parent ? `${details.parent.slice(0, 7)} → ${commit.shortHash}` : `Root commit ${commit.shortHash}`;
      const context = [
        comparison,
        file.previousPath ? `from ${file.previousPath}` : changeLabels[file.status],
        file.oldMode !== '000000' && file.newMode !== '000000' && file.oldMode !== file.newMode
          ? `mode ${file.oldMode} → ${file.newMode}` : null,
        result.binary ? 'Binary content; text diff unavailable' : null,
        result.tooLarge ? 'File exceeds the text preview limit' : null,
        !result.binary && !result.tooLarge && result.original === result.modified ? 'No text changes' : null,
      ].filter(Boolean).join(' · ');
      activeDiffHandler.current(file.path, result.original, result.modified, context);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof ApiError ? err.message : 'Cannot load commit file diff');
    } finally {
      if (!request.signal.aborted) setBusyPath(null);
    }
  }

  return (
    <ul className="git-history-list text-xs">
      {commits.map(commit => {
        const expanded = selected === commit.hash;
        return (
          <li key={commit.hash}>
            <button type="button" className="git-history-commit" title={commit.subject}
              aria-controls={expanded ? detailsId : undefined} aria-expanded={expanded} onClick={() => void selectCommit(commit)}>
              <span className="git-history-subject font-medium">{commit.subject || '(no subject)'}</span>
              <span className="git-history-meta font-mono"><span>{commit.shortHash} · {commit.author}</span><span>{commit.date}</span></span>
            </button>
            {expanded && (
              <div id={detailsId} className="git-history-details">
                {error && <p className="git-history-note" data-error="true" role="alert">{error}</p>}
                {!details && !error && <p className="git-history-note" role="status">Loading commit changes…</p>}
                {details && (
                  <>
                    <p className="git-history-note">{details.parent ? `Compared with first parent ${details.parent.slice(0, 7)}` : 'Root commit'}</p>
                    {details.omitted && <p className="git-history-note">Some Git paths could not be displayed.</p>}
                    {details.truncated && <p className="git-history-note">Only the first {details.files.length} changed files are listed.</p>}
                    {details.files.length > 0
                      ? <HistoryTree node={historyTree(details.files)} busyPath={busyPath} onOpen={file => void viewDiff(commit, file)} />
                      : <p className="git-history-note">No changed files to display.</p>}
                  </>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
