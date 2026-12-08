import { useEffect, useState } from 'react';
import { ArrowUp, Folder, Github } from 'lucide-react';
import { api } from '../lib/api';
import type { Project } from '../lib/types';

type FolderView = { currentPath: string; parentPath: string | null; selectable: boolean; entries: { name: string; path: string }[] };
type Connection = { configured: boolean; connected: boolean; login?: string; installUrl?: string };
type Repo = { id: number; fullName: string; name: string; private: boolean };
const panelStyle = { backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' };
const button = 'flex min-h-9 items-center gap-1.5 border px-2 text-xs cursor-pointer disabled:opacity-45';

export function ProjectImport({ admin, initialGithub, onAdded }: { admin: boolean; initialGithub: string | null; onAdded: (p: Project) => void }) {
  const [mode, setMode] = useState<'local' | 'github'>(admin && initialGithub ? 'github' : 'local');
  const [folder, setFolder] = useState<FolderView>();
  const [connection, setConnection] = useState<Connection>();
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repoId, setRepoId] = useState('');
  const [filter, setFilter] = useState('');
  const [name, setName] = useState('');
  const [folderBusy, setFolderBusy] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState(initialGithub === 'error' ? 'GitHub authorization did not complete. Try connecting again.' : '');

  function showError(err: unknown) { setError(err instanceof Error ? err.message : 'Request failed.'); }

  async function browse(target?: string) {
    setFolderBusy(true);
    setError('');
    try {
      const next = await api<FolderView>(`/api/projects/browse${target ? `?path=${encodeURIComponent(target)}` : ''}`);
      setFolder(next);
      setName(next.selectable ? (next.currentPath.split(/[\\/]/).pop() ?? '') : '');
    } catch (err) { showError(err); } finally { setFolderBusy(false); }
  }

  async function loadGitHub() {
    setActionBusy(true);
    try {
      const status = await api<Connection>('/api/github/status');
      setConnection(status);
      setRepos(status.connected ? (await api<{ repos: Repo[] }>('/api/github/repos')).repos : []);
    } catch (err) { showError(err); } finally { setActionBusy(false); }
  }

  useEffect(() => { void browse().then(() => {
    if (initialGithub === 'error') setError(prev => prev || 'GitHub authorization did not complete. Try connecting again.');
  }); }, []);
  useEffect(() => { if (mode === 'github') void loadGitHub(); }, [mode]);

  async function submit() {
    if (!folder?.selectable) return;
    setError('');
    setActionBusy(true);
    try {
      const { project } = await api<{ project: Project }>(mode === 'local' ? '/api/projects' : '/api/github/clone', {
        method: 'POST', body: JSON.stringify(mode === 'local' ? { rootPath: folder.currentPath, name: name.trim() } : { parentPath: folder.currentPath, repoId: Number(repoId) }),
      });
      onAdded(project);
    } catch (err) { showError(err); } finally { setActionBusy(false); }
  }

  return <div className="space-y-2 border p-2" style={panelStyle}>
    <div className="flex flex-wrap gap-1">
      <button type="button" className={button} style={{ ...panelStyle, borderColor: mode === 'local' ? 'var(--accent)' : 'var(--border)' }} disabled={actionBusy} onClick={() => { setMode('local'); setError(''); }}>Open existing</button>
      {admin && <button type="button" className={button} style={{ ...panelStyle, borderColor: mode === 'github' ? 'var(--accent)' : 'var(--border)' }} disabled={actionBusy} onClick={() => { setMode('github'); setError(''); }}><Github size={13} /> Clone from GitHub</button>}
    </div>
    {mode === 'github' && <div className="space-y-2 text-xs">
      {connection?.configured === false && <p>GitHub App is not configured on this server.</p>}
      {connection?.installUrl && <a className="block underline" href={connection.installUrl} target="_blank" rel="noreferrer">Install app or grant repository access</a>}
      {connection?.configured && !connection.connected && <a className={button} style={panelStyle} href="/api/github/connect">Connect GitHub</a>}
      {connection?.connected && <>
        <p className="break-all">Connected as {connection.login}</p>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={button} style={panelStyle} disabled={actionBusy} onClick={() => { setError(''); void loadGitHub(); }}>Refresh repos</button>
          <button type="button" className={button} style={panelStyle} disabled={actionBusy} onClick={async () => {
            setActionBusy(true); setError('');
            try { await api('/api/github/connection', { method: 'DELETE' }); setRepoId(''); await loadGitHub(); }
            catch (err) { showError(err); } finally { setActionBusy(false); }
          }}>Disconnect</button>
        </div>
        <input className="w-full border px-2 py-2" style={panelStyle} aria-label="Search repositories" placeholder="Search repositories" value={filter} onChange={e => { setFilter(e.target.value); setRepoId(''); }} />
        <select className="w-full border px-2 py-2" style={panelStyle} aria-label="Repository" value={repoId} onChange={e => setRepoId(e.target.value)}>
          <option value="">Select repository</option>
          {repos.filter(repo => repo.fullName.toLowerCase().includes(filter.toLowerCase())).map(repo => <option key={repo.id} value={repo.id}>{repo.fullName}{repo.private ? ' (private)' : ''}</option>)}
        </select>
        {!actionBusy && repos.length === 0 && <p>No authorized repositories. Check the GitHub App installation.</p>}
      </>}
    </div>}
    <div className="flex items-center gap-1 text-xs">
      <span className="min-w-0 flex-1 break-all font-mono">{folder?.currentPath ?? '/home'}</span>
      {folder?.parentPath && <button type="button" className={button} style={panelStyle} aria-label="Parent folder" disabled={folderBusy || actionBusy} onClick={() => void browse(folder.parentPath!)}><ArrowUp size={13} /></button>}
    </div>
    <div className="max-h-48 overflow-y-auto border" style={panelStyle}>
      {folder?.entries.map(entry => <button key={entry.path} type="button" className="flex min-h-9 w-full items-center gap-1.5 px-2 text-left text-xs cursor-pointer disabled:opacity-45" disabled={folderBusy || actionBusy} onClick={() => void browse(entry.path)}>
        <Folder size={13} className="shrink-0" /><span className="truncate">{entry.name}</span>
      </button>)}
      {folderBusy ? <p className="p-2 text-xs">Loading folders...</p> : !folder?.entries.length && <p className="p-2 text-xs">No subfolders available.</p>}
    </div>
    {folder && !folder.selectable && <p className="text-xs" style={{ color: 'var(--muted)' }}>Browse into an allowed folder under /home. If none appear, ask an admin to add a partition.</p>}
    {mode === 'local' && <input className="w-full border px-2 py-2 text-xs" style={panelStyle} aria-label="Project name" placeholder="Project name" value={name} onChange={e => setName(e.target.value)} />}
    {mode === 'github' && folder?.selectable && repoId && <p className="break-all text-xs">Clone into {folder.currentPath}/{repos.find(r => String(r.id) === repoId)?.name}</p>}
    {error && <p role="alert" className="break-words text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
    <button type="button" className={`${button} w-full justify-center`} style={{ ...panelStyle, borderColor: 'var(--accent)' }} onClick={() => void submit()} disabled={folderBusy || actionBusy || !folder?.selectable || (mode === 'local' ? !name.trim() : !connection?.connected || !repoId)}>
      {actionBusy ? 'Working...' : mode === 'local' ? 'Open project' : 'Clone repository'}
    </button>
  </div>;
}
