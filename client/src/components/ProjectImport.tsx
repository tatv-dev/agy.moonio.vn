import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, ChevronRight, Folder, FolderOpen, FolderPlus, RotateCw, X } from 'lucide-react';
import { api } from '../lib/api';
import type { Project } from '../lib/types';

type FolderView = { currentPath: string | null; parentPath: string | null; selectable: boolean; entries: { name: string; path: string }[] };

export function ProjectImport({ mode, onAdded, onCancel }: { mode: 'new' | 'open'; onAdded: (project: Project) => void; onCancel: () => void }) {
  const isNew = mode === 'new';
  const [folder, setFolder] = useState<FolderView>();
  const [name, setName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderBusy, setFolderBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const busy = folderBusy || saving;

  async function browse(target?: string, signal?: AbortSignal) {
    setFolderBusy(true); setError('');
    setCreatingFolder(false); setFolderName('');
    try {
      const next = await api<FolderView>(`/api/projects/browse${target ? `?path=${encodeURIComponent(target)}` : ''}`, { signal });
      if (signal?.aborted) return;
      setFolder(next);
      if (!isNew) setName(next.selectable ? next.currentPath?.split(/[\\/]/).filter(Boolean).at(-1) ?? '' : '');
    } catch (err) { if (!signal?.aborted) setError(err instanceof Error ? err.message : 'Could not load folders.'); }
    finally { if (!signal?.aborted) setFolderBusy(false); }
  }

  useEffect(() => { const request = new AbortController(); void browse(undefined, request.signal); return () => request.abort(); }, []);

  async function createFolder() {
    if (busy || !folder?.selectable || !folder.currentPath || !folderName.trim()) return;
    setError(''); setSaving(true);
    try {
      const result = await api<{ path: string }>('/api/projects/new-folder', {
        method: 'POST',
        body: JSON.stringify({ parentPath: folder.currentPath, name: folderName.trim(), registerProject: false }),
      });
      await browse(result.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the folder.');
    } finally { setSaving(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || creatingFolder || !folder?.selectable || !folder.currentPath || !name.trim()) return;
    setError(''); setSaving(true);
    try {
      const payload = isNew ? { parentPath: folder.currentPath, name: name.trim() } : { rootPath: folder.currentPath, name: name.trim() };
      const { project } = await api<{ project: Project }>(isNew ? '/api/projects/new-folder' : '/api/projects', { method: 'POST', body: JSON.stringify(payload) });
      onAdded(project);
    } catch (err) { setError(err instanceof Error ? err.message : isNew ? 'Could not create the project.' : 'Could not open the project.'); }
    finally { setSaving(false); }
  }

  return <form className="explorer-open" onSubmit={submit} aria-label={isNew ? 'Create project folder' : 'Open server folder'}>
    <div className="explorer-open-heading">
      <FolderOpen size={16} /><strong>{isNew ? 'New project' : 'Open a folder'}</strong>
      {!isNew && <button className="ui-button" type="button" aria-label="Create folder" title={folder?.selectable ? 'Create folder here' : 'Open an allowed parent folder first'} disabled={busy || !folder?.selectable || creatingFolder} onClick={() => { setError(''); setCreatingFolder(true); }}><FolderPlus size={16} aria-hidden="true" /></button>}
      <button className="ui-button popup-btn popup-btn-cancel" type="button" title="Cancel" aria-label="Cancel" onClick={onCancel} disabled={saving}><X size={15} aria-hidden="true" /></button>
    </div>
    {isNew && <p className="explorer-empty">Choose where to create the new project folder.</p>}
    <div className="explorer-location" title={folder?.currentPath ?? undefined}>
      {folder?.currentPath && <button type="button" className="ui-button" disabled={busy} aria-label={folder.parentPath ? 'Parent folder' : 'Back to allowed folders'} onClick={() => void browse(folder.parentPath ?? undefined)}><ArrowLeft size={15} /></button>}
      <span>{folder?.currentPath ?? 'Allowed server folders'}</span>
    </div>
    {creatingFolder && <div className="explorer-open">
      <label className="explorer-field">New folder name<input autoFocus value={folderName} maxLength={80} disabled={busy} onChange={(event) => setFolderName(event.target.value)} onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void createFolder();
      }} /></label>
      <div className="explorer-open-heading">
        <button type="button" className="ui-button popup-btn popup-btn-confirm" title="Create folder" aria-label="Create folder" disabled={busy || !folderName.trim()} onClick={() => void createFolder()}><Check size={15} aria-hidden="true" /></button>
        <button type="button" className="ui-button popup-btn popup-btn-cancel" title="Cancel" aria-label="Cancel" disabled={busy} onClick={() => { setCreatingFolder(false); setFolderName(''); setError(''); }}><X size={15} aria-hidden="true" /></button>
      </div>
    </div>}
    <div className="explorer-folder-list" aria-busy={folderBusy}>
      {folderBusy ? <p role="status">Loading folders…</p> : folder?.entries.length ? folder.entries.map(entry => <button key={entry.path} type="button" disabled={saving} onClick={() => void browse(entry.path)} title={entry.path}><Folder size={15} /><span>{entry.name}</span><ChevronRight size={13} /></button>) : folder && <p>{folder.currentPath ? 'No subfolders here.' : 'No allowed folders are configured on the server.'}</p>}
    </div>
    {error && <p className="ide-inline-error" role="alert">{error}</p>}
    {error && !folder && <button type="button" className="ui-button settings-icon-btn" title="Retry" aria-label="Retry" onClick={() => void browse()}><RotateCw size={15} aria-hidden="true" /></button>}
    {!creatingFolder && <>
      {folder?.selectable && <label className="explorer-field">{isNew ? 'Project and folder name' : 'Project name'}<input value={name} onChange={event => setName(event.target.value)} required disabled={busy} maxLength={80} /></label>}
      <button type="submit" className="ui-button popup-btn popup-btn-confirm" title={isNew ? 'Create project' : 'Open this folder'} aria-label={isNew ? 'Create project' : 'Open this folder'} disabled={busy || !folder?.selectable || !name.trim()}><Check size={16} aria-hidden="true" /></button>
    </>}
  </form>;
}
