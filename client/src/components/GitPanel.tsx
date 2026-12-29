import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  Undo2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { GitCommit, GitReposResult, GitRepoSummary, GitStatusResult, Project } from '../lib/types';
import type { RequestConfirm } from './WorkspaceConfirm';
import './git-history.css';

interface GitPanelProps {
  project: Project | null;
  refreshTrigger?: number;
  onStatusChange: (projectId: string, status: GitStatusResult) => void;
  onOpenDiff: (path: string, original: string, modified: string, context?: string) => void;
  requestConfirm: RequestConfirm;
}

function aggregateGitStatus(repos: GitRepoSummary[], fallbackError?: string): GitStatusResult {
  if (repos.length === 0) {
    return { isRepo: false, branch: '', ahead: 0, behind: 0, files: [], ...(fallbackError ? { error: fallbackError } : {}) };
  }
  if (repos.length === 1 && !repos[0].path) {
    return repos[0].status;
  }
  const files = repos.flatMap((repo) => {
    const prefix = repo.path ? `${repo.path}/` : '';
    return repo.status.files.map((f) => ({
      ...f,
      path: `${prefix}${f.path}`,
    }));
  });
  const firstValid = repos.find((r) => r.status.isRepo);
  return {
    isRepo: Boolean(firstValid),
    branch: firstValid?.status.branch ?? '',
    ahead: repos.reduce((sum, r) => sum + (r.status.ahead || 0), 0),
    behind: repos.reduce((sum, r) => sum + (r.status.behind || 0), 0),
    files,
  };
}

function repoQuery(repoPath: string, params?: Record<string, string>): string {
  const qs = new URLSearchParams(params);
  if (repoPath) qs.set('repo', repoPath);
  const str = qs.toString();
  return str ? `?${str}` : '';
}

function withRepoBody<T extends Record<string, unknown>>(repoPath: string, body: T): T & { repo?: string } {
  return repoPath ? { ...body, repo: repoPath } : body;
}

export function GitPanel({ project, refreshTrigger = 0, onStatusChange, onOpenDiff, requestConfirm }: GitPanelProps) {
  const [repos, setRepos] = useState<GitRepoSummary[] | null>(null);
  const [rootError, setRootError] = useState('');
  const [view, setView] = useState<'changes' | 'history'>('changes');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [repoRefreshTick, setRepoRefreshTick] = useState(0);
  const projectIdRef = useRef(project?.id);
  projectIdRef.current = project?.id;
  const inFlightRef = useRef(false);
  const initializedProjectRef = useRef<string | undefined>(undefined);

  const emitAggregated = useCallback((projectId: string, list: GitRepoSummary[], err?: string) => {
    onStatusChange(projectId, aggregateGitStatus(list, err));
  }, [onStatusChange]);

  const refreshRepos = useCallback(async (silent = false) => {
    const id = projectIdRef.current;
    if (!id || (silent && inFlightRef.current)) return;
    inFlightRef.current = true;
    if (!silent) setRootError('');
    try {
      const res = await api<GitReposResult>(`/api/projects/${id}/git/repos`, { cache: 'no-store' });
      if (projectIdRef.current !== id) return;
      setRepos(res.repos);
      if (res.error) setRootError(res.error);
      emitAggregated(id, res.repos, res.error);
      if (initializedProjectRef.current !== id) {
        initializedProjectRef.current = id;
        const initial: Record<string, boolean> = {};
        const anyDirty = res.repos.some((r) => r.status.files.length > 0);
        res.repos.forEach((r, idx) => {
          initial[r.path] = res.repos.length === 1 || (anyDirty ? r.status.files.length > 0 : idx === 0);
        });
        setExpanded(initial);
      }
      setRepoRefreshTick((v) => v + 1);
    } catch (err) {
      if (projectIdRef.current === id && !silent) {
        setRootError(err instanceof ApiError ? err.message : 'Failed to load git status');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [emitAggregated]);

  useEffect(() => {
    initializedProjectRef.current = undefined;
    setRepos(null);
    setExpanded({});
    setRootError('');
    if (project?.id) void refreshRepos(false);
  }, [project?.id, refreshRepos]);

  useEffect(() => {
    if (!project?.id || !refreshTrigger) return;
    void refreshRepos(true);
  }, [project?.id, refreshTrigger, refreshRepos]);

  useEffect(() => {
    if (!project?.id) return;
    const poll = () => {
      if (document.visibilityState === 'visible') void refreshRepos(true);
    };
    const timer = window.setInterval(poll, 5000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [project?.id, refreshRepos]);

  const handleRepoStatusChange = useCallback((repoPath: string, nextStatus: GitStatusResult) => {
    setRepos((prev) => {
      if (!prev) return prev;
      const updated = prev.map((r) => (r.path === repoPath ? { ...r, status: nextStatus } : r));
      if (projectIdRef.current) emitAggregated(projectIdRef.current, updated);
      return updated;
    });
  }, [emitAggregated]);

  if (!project) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }}>
        Select a project to manage Git.
      </div>
    );
  }

  if (repos === null && !rootError) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }} role="status">
        Checking Git repository…
      </div>
    );
  }

  if (!repos || repos.length === 0) {
    return (
      <div className="p-4 text-xs" style={{ color: 'var(--muted)' }}>
        {rootError ? (
          <p style={{ color: 'var(--danger)' }}>{rootError}</p>
        ) : (
          <p>This folder is not a Git repository.</p>
        )}
      </div>
    );
  }

  const isMultiRepo = repos.length > 1;

  return (
    <div className="git-panel h-full min-h-0 overflow-y-auto">
      <div className="git-history-switch" role="group" aria-label="Source control view">
        <button type="button" aria-pressed={view === 'changes'} onClick={() => setView('changes')}>Changes</button>
        <button type="button" aria-pressed={view === 'history'} onClick={() => setView('history')}>History</button>
      </div>

      {!isMultiRepo ? (
        <GitRepoSection
          key={`${project.id}:${repos[0].path}`}
          projectId={project.id}
          repo={repos[0]}
          view={view}
          refreshTick={repoRefreshTick}
          showRepoPathBadge={Boolean(repos[0].path)}
          onRepoStatusChange={handleRepoStatusChange}
          onOpenDiff={onOpenDiff}
          requestConfirm={requestConfirm}
        />
      ) : (
        <div className="git-repo-list">
          <div className="git-repo-summary">
            <FolderGit2 size={12} aria-hidden="true" />
            <span>Repositories</span>
            <span className="git-section-count">{repos.length}</span>
          </div>
          {repos.map((repo) => {
            const isOpen = Boolean(expanded[repo.path]);
            const changeCount = repo.status.files.length;
            const labelPath = repo.path || 'root';
            return (
              <section key={repo.path || '__root__'} className="git-repo-item" data-open={isOpen}>
                <button
                  type="button"
                  className="git-repo-header"
                  aria-expanded={isOpen}
                  onClick={() => setExpanded((prev) => ({ ...prev, [repo.path]: !prev[repo.path] }))}
                  title={repo.path ? `${repo.name} (${repo.path})` : `${repo.name} (project root)`}
                >
                  {isOpen ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
                  <FolderGit2 size={13} className="shrink-0 git-repo-icon" />
                  <span className="git-repo-title">
                    <strong>{repo.name}</strong>
                    {repo.path && repo.path !== repo.name && <small>{labelPath}</small>}
                  </span>
                  {repo.status.isRepo && repo.status.branch && (
                    <span className="git-repo-branch" title={`Branch: ${repo.status.branch}`}>
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{repo.status.branch}</span>
                    </span>
                  )}
                  {(repo.status.ahead > 0 || repo.status.behind > 0) && (
                    <span className="git-repo-sync font-mono">
                      {repo.status.behind > 0 && `↓${repo.status.behind}`}
                      {repo.status.ahead > 0 && `↑${repo.status.ahead}`}
                    </span>
                  )}
                  <span className="git-section-count" data-dirty={changeCount > 0 || undefined}>
                    {changeCount}
                  </span>
                </button>
                {isOpen && (
                  <div className="git-repo-body">
                    <GitRepoSection
                      projectId={project.id}
                      repo={repo}
                      view={view}
                      refreshTick={repoRefreshTick}
                      showRepoPathBadge={false}
                      onRepoStatusChange={handleRepoStatusChange}
                      onOpenDiff={onOpenDiff}
                      requestConfirm={requestConfirm}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface GitRepoSectionProps {
  projectId: string;
  repo: GitRepoSummary;
  view: 'changes' | 'history';
  refreshTick: number;
  showRepoPathBadge: boolean;
  onRepoStatusChange: (repoPath: string, status: GitStatusResult) => void;
  onOpenDiff: GitPanelProps['onOpenDiff'];
  requestConfirm: RequestConfirm;
}

function GitRepoSection({
  projectId,
  repo,
  view,
  refreshTick,
  showRepoPathBadge,
  onRepoStatusChange,
  onOpenDiff,
  requestConfirm,
}: GitRepoSectionProps) {
  const status = repo.status;
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [commitMsg, setCommitMsg] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const repoPath = repo.path;

  const refreshMeta = useCallback(async () => {
    if (!status.isRepo) {
      setBranches([]);
      setCommits([]);
      return;
    }
    try {
      const [b, l] = await Promise.all([
        api<{ branches: string[] }>(`/api/projects/${projectId}/git/branches${repoQuery(repoPath)}`, { cache: 'no-store' }),
        api<{ commits: GitCommit[] }>(`/api/projects/${projectId}/git/log${repoQuery(repoPath, { limit: '15' })}`, { cache: 'no-store' }),
      ]);
      setBranches(b.branches);
      setCommits(l.commits);
    } catch {
      // Non-fatal metadata refresh
    }
  }, [projectId, repoPath, status.isRepo]);

  useEffect(() => {
    void refreshMeta();
  }, [refreshMeta, refreshTick]);

  async function refreshAll() {
    const s = await api<GitStatusResult>(`/api/projects/${projectId}/git/status${repoQuery(repoPath)}`, { cache: 'no-store' });
    onRepoStatusChange(repoPath, s);
    await refreshMeta();
  }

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
    try {
      const diff = await api<{ original: string; modified: string }>(
        `/api/projects/${projectId}/git/diff${repoQuery(repoPath, { path: filePath, staged: String(staged) })}`,
      );
      const displayPath = repoPath ? `${repoPath}/${filePath}` : filePath;
      onOpenDiff(displayPath, diff.original, diff.modified);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cannot load diff');
    }
  }

  if (!status.isRepo) {
    return (
      <div className="p-3 text-xs" style={{ color: 'var(--muted)' }}>
        {status.error ? (
          <p style={{ color: 'var(--danger)' }}>{status.error}</p>
        ) : (
          <p>This folder is not a Git repository.</p>
        )}
      </div>
    );
  }

  const stagedFiles = status.files.filter((f) => f.staged);
  const unstagedFiles = status.files.filter((f) => f.unstaged);

  return (
    <>
      <div hidden={view !== 'changes'} className="git-panel-content">
        {showRepoPathBadge && (
          <div className="git-repo-path-pill" title={`Git repository in ${repoPath}`}>
            <FolderGit2 size={12} aria-hidden="true" />
            <span>{repoPath}</span>
          </div>
        )}

        {/* Header Controls */}
        <div className="git-panel-card space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <GitBranch size={14} style={{ color: 'var(--accent)' }} className="shrink-0" />
              <span className="git-branch-select-wrap">
                <select
                  value={status.branch}
                  disabled={loading}
                  onChange={(e) =>
                    runAction(async () => {
                      const s = await api<GitStatusResult>(`/api/projects/${projectId}/git/checkout`, {
                        method: 'POST',
                        body: JSON.stringify(withRepoBody(repoPath, { branch: e.target.value })),
                      });
                      onRepoStatusChange(repoPath, s);
                      await refreshMeta();
                    })
                  }
                  className="git-panel-field git-branch-select"
                  aria-label={`Current branch for ${repo.name}`}
                >
                  {branches.length === 0 && status.branch && <option value={status.branch}>{status.branch}</option>}
                  {branches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <ChevronDown size={15} className="git-branch-select-icon" aria-hidden="true" />
              </span>
              <button
                type="button"
                onClick={() => setShowNewBranch((v) => !v)}
                className="git-panel-button"
                aria-pressed={showNewBranch}
                aria-label="New branch"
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
                      `/api/projects/${projectId}/git/pull`,
                      { method: 'POST', body: JSON.stringify(withRepoBody(repoPath, {})) },
                    );
                    onRepoStatusChange(repoPath, res.status);
                    setOutput(res.output || 'Pulled.');
                  })
                }
                className="git-panel-button"
                title="Git pull"
              >
                <ArrowDown size={12} />
                {status.behind > 0 && <span className="font-mono text-[10px]">{status.behind}</span>}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() =>
                  runAction(async () => {
                    const res = await api<{ output: string; status: GitStatusResult }>(
                      `/api/projects/${projectId}/git/push`,
                      { method: 'POST', body: JSON.stringify(withRepoBody(repoPath, {})) },
                    );
                    onRepoStatusChange(repoPath, res.status);
                    setOutput(res.output || 'Pushed.');
                  })
                }
                className="git-panel-button"
                title="Git push"
              >
                <ArrowUp size={12} />
                {status.ahead > 0 && <span className="font-mono text-[10px]">{status.ahead}</span>}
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
                className="git-panel-field flex-1"
                aria-label="New branch name"
              />
              <button
                type="button"
                disabled={!newBranch.trim() || loading}
                onClick={() =>
                  runAction(async () => {
                    await api(`/api/projects/${projectId}/git/checkout`, {
                      method: 'POST',
                      body: JSON.stringify(withRepoBody(repoPath, { branch: newBranch.trim(), create: true })),
                    });
                    setNewBranch('');
                    setShowNewBranch(false);
                    await refreshAll();
                  })
                }
                className="git-panel-button git-panel-primary"
              >
                Create
              </button>
            </div>
          )}
        </div>

        {/* Commit Box */}
        <div className="git-panel-card space-y-2">
          <textarea
            rows={2}
            placeholder="Commit message..."
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            className="git-panel-field git-commit-field"
            aria-label={`Commit message for ${repo.name}`}
          />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={loading || !commitMsg.trim() || stagedFiles.length === 0}
              onClick={() =>
                runAction(async () => {
                  const res = await api<{ output: string; status: GitStatusResult }>(
                    `/api/projects/${projectId}/git/commit`,
                    {
                      method: 'POST',
                      body: JSON.stringify(withRepoBody(repoPath, { message: commitMsg })),
                    },
                  );
                  setCommitMsg('');
                  onRepoStatusChange(repoPath, res.status);
                  setOutput('Committed.');
                  await refreshMeta();
                })
              }
              className="git-panel-button git-panel-primary flex-1"
            >
              <Check size={13} />
              <span>Commit ({stagedFiles.length})</span>
            </button>
            <button
              type="button"
              disabled={loading || unstagedFiles.length === 0}
              onClick={() =>
                runAction(async () => {
                  const s = await api<GitStatusResult>(`/api/projects/${projectId}/git/stage`, {
                    method: 'POST',
                    body: JSON.stringify(withRepoBody(repoPath, {})),
                  });
                  onRepoStatusChange(repoPath, s);
                })
              }
              className="git-panel-button"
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
        <div className="git-file-sections">
          <div className="git-file-section">
            <h3 className="git-section-heading">Staged <span className="git-section-count">{stagedFiles.length}</span></h3>
            {stagedFiles.map((f) => (
              <div
                key={`staged-${f.path}`}
                className="workspace-row git-change-row text-xs font-mono"
              >
                <button
                  type="button"
                  onClick={() => handleViewDiff(f.path, true)}
                  className="git-change-file workspace-row-main flex-1"
                  style={{ color: 'var(--success)' }}
                  title={f.path}
                  aria-label={`View staged diff for ${f.path}`}
                >
                  <span className="git-change-badge" aria-hidden="true">[{f.indexStatus}]</span>
                  <GitFileName path={f.path} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    runAction(async () => {
                      const s = await api<GitStatusResult>(`/api/projects/${projectId}/git/unstage`, {
                        method: 'POST',
                        body: JSON.stringify(withRepoBody(repoPath, { paths: [f.path] })),
                      });
                      onRepoStatusChange(repoPath, s);
                    })
                  }
                  className="workspace-row-action"
                  aria-label={`Unstage ${f.path}`}
                  title="Unstage"
                >
                  <Minus size={12} />
                </button>
              </div>
            ))}
          </div>

          <div className="git-file-section">
            <h3 className="git-section-heading">Changes <span className="git-section-count">{unstagedFiles.length}</span></h3>
            {unstagedFiles.map((f) => (
              <div
                key={`unstaged-${f.path}`}
                className="workspace-row git-change-row text-xs font-mono"
              >
                <button
                  type="button"
                  onClick={() => handleViewDiff(f.path, false)}
                  className="git-change-file workspace-row-main flex-1"
                  style={{ color: f.untracked ? 'var(--accent)' : 'var(--warning)' }}
                  title={f.path}
                  aria-label={`View unstaged diff for ${f.path}`}
                >
                  <span className="git-change-badge" aria-hidden="true">[{f.untracked ? 'U' : f.workTreeStatus}]</span>
                  <GitFileName path={f.path} />
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {!f.untracked && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => requestConfirm({ message: `Discard changes in ${f.path}?`, label: 'Discard changes', run: () => {
                        void runAction(async () => {
                          const s = await api<GitStatusResult>(
                            `/api/projects/${projectId}/git/discard`,
                            { method: 'POST', body: JSON.stringify(withRepoBody(repoPath, { paths: [f.path] })) },
                          );
                          onRepoStatusChange(repoPath, s);
                        });
                      } })}
                      className="workspace-row-action"
                      data-danger
                      aria-label={`Discard changes in ${f.path}`}
                      title="Discard changes"
                    >
                      <Undo2 size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      runAction(async () => {
                        const s = await api<GitStatusResult>(`/api/projects/${projectId}/git/stage`, {
                          method: 'POST',
                          body: JSON.stringify(withRepoBody(repoPath, { paths: [f.path] })),
                        });
                        onRepoStatusChange(repoPath, s);
                      })
                    }
                    className="workspace-row-action"
                    aria-label={`Stage ${f.path}`}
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
        <div className="git-panel-content git-panel-history">
          <div className="git-section-heading">
            <GitCommitHorizontal size={12} />
            <span>Recent Commits</span>
          </div>
          {!commits.length && <p className="git-history-note text-xs">No recent commits.</p>}
          <GitHistory key={`${projectId}:${repoPath}`} projectId={projectId} repoPath={repoPath} commits={commits} onOpenDiff={onOpenDiff} />
        </div>
      )}
    </>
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

function GitFileName({ path }: { path: string }) {
  const separator = path.lastIndexOf('/');
  return <span className="git-file-label">
    <span className="git-file-name">{path.slice(separator + 1)}</span>
    {separator >= 0 && <span className="git-file-directory">{path.slice(0, separator)}</span>}
  </span>;
}

const changeLabels: Record<string, string> = { A: 'Added', D: 'Deleted', M: 'Modified', R: 'Renamed', C: 'Copied', T: 'Type changed' };

function HistoryFileList({ files, busyPath, onOpen }: {
  files: HistoryFile[];
  busyPath: string | null;
  onOpen: (file: HistoryFile) => void;
}) {
  return (
    <ul className="git-history-files" aria-label="Changed files">
      {files.map(file => {
        const label = `${changeLabels[file.status] ?? file.status}: ${file.previousPath ? `${file.previousPath} → ` : ''}${file.path}`;
        return (
          <li key={`file:${file.path}`}>
            <button type="button" className="git-history-file workspace-row" title={label} aria-label={label}
              aria-busy={file.path === busyPath} disabled={file.path === busyPath} onClick={() => onOpen(file)}>
              <FileDiff size={13} aria-hidden="true" />
              <GitFileName path={file.path} />
              <span className="git-history-file-status" data-status={file.status} aria-hidden="true">{file.status}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function GitHistory({ projectId, repoPath, commits, onOpenDiff }: {
  projectId: string;
  repoPath: string;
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
      const result = await api<CommitDetails>(`${rootUrl}/${commit.hash}${repoQuery(repoPath)}`, { signal: request.signal });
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
      const result = await api<HistoricalDiff>(
        `${rootUrl}/${commit.hash}/diff${repoQuery(repoPath, { path: file.path })}`,
        { signal: request.signal },
      );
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
      const displayPath = repoPath ? `${repoPath}/${file.path}` : file.path;
      activeDiffHandler.current(displayPath, result.original, result.modified, context);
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
            <button type="button" className="git-history-commit workspace-row" title={commit.subject}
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
                      ? <HistoryFileList files={details.files} busyPath={busyPath} onOpen={file => void viewDiff(commit, file)} />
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
