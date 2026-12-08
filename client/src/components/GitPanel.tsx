import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { GitCommit, GitStatusResult, Project } from '../lib/types';
import type { RequestConfirm } from './WorkspaceConfirm';

interface GitPanelProps {
  project: Project | null;
  onOpenDiff: (path: string, original: string, modified: string) => void;
  requestConfirm: RequestConfirm;
}

export function GitPanel({ project, onOpenDiff, requestConfirm }: GitPanelProps) {
  const [status, setStatus] = useState<GitStatusResult | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [commitMsg, setCommitMsg] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');

  async function refresh() {
    if (!project) return;
    setError('');
    try {
      const s = await api<GitStatusResult>(`/api/projects/${project.id}/git/status`);
      setStatus(s);
      if (s.isRepo) {
        const [b, l] = await Promise.all([
          api<{ branches: string[] }>(`/api/projects/${project.id}/git/branches`),
          api<{ commits: GitCommit[] }>(`/api/projects/${project.id}/git/log?limit=15`),
        ]);
        setBranches(b.branches);
        setCommits(l.commits);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load git status');
    }
  }

  useEffect(() => {
    setStatus(null);
    setOutput('');
    setError('');
    if (project) refresh();
  }, [project?.id]);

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

  if (status && !status.isRepo) {
    return (
      <div className="p-4 text-xs space-y-2" style={{ color: 'var(--muted)' }}>
        {status.error ? (
          <p style={{ color: 'var(--danger)' }}>{status.error}</p>
        ) : (
          <p>This folder is not a Git repository.</p>
        )}
        <button
          type="button"
          onClick={refresh}
          className="px-2.5 py-1 border text-xs cursor-pointer"
          style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
        >
          Refresh
        </button>
      </div>
    );
  }

  const stagedFiles = status?.files.filter((f) => f.staged) ?? [];
  const unstagedFiles = status?.files.filter((f) => f.unstaged) ?? [];

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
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
            <button
              type="button"
              disabled={loading}
              onClick={refresh}
              className="p-1.5 border cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
              title="Refresh Git"
            >
              <RefreshCw size={12} />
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

      {/* Changed Files & History */}
      <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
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

        <div className="p-2.5 space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
            <GitCommitHorizontal size={12} />
            <span>Recent Commits</span>
          </div>
          {commits.map((c) => (
            <div key={c.hash} className="py-1 text-xs border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
              <div className="truncate font-medium">{c.subject}</div>
              <div className="text-[11px] font-mono flex justify-between" style={{ color: 'var(--muted)' }}>
                <span>{c.shortHash} - {c.author}</span>
                <span>{c.date}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
