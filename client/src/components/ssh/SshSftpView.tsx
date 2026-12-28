import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  Archive,
  ArrowUp,
  Check,
  Download,
  File,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  Home,
  Image as ImageIcon,
  Pencil,
  PlugZap,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import type { SftpEntry } from './types';

interface SshSftpViewProps {
  serverId: string;
  active: boolean;
}

function formatSize(bytes: number, isDir: boolean): string {
  if (isDir) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${parseFloat((bytes / Math.pow(1024, idx)).toFixed(1))} ${units[idx]}`;
}

function renderEntryIcon(entry: SftpEntry) {
  if (entry.isDir) return <Folder size={15} style={{ color: '#e3b341', flexShrink: 0 }} />;
  const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
  if (['txt', 'md', 'json', 'yml', 'yaml', 'xml', 'conf', 'ini', 'sh', 'bash', 'js', 'ts', 'tsx', 'go', 'py', 'php', 'html', 'css', 'env', 'sql', 'log', 'toml'].includes(ext)) {
    return <FileText size={15} style={{ color: '#58a6ff', flexShrink: 0 }} />;
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico'].includes(ext)) {
    return <ImageIcon size={15} style={{ color: '#bc8cff', flexShrink: 0 }} />;
  }
  if (['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar'].includes(ext)) {
    return <Archive size={15} style={{ color: '#f85149', flexShrink: 0 }} />;
  }
  return <File size={15} style={{ color: 'var(--muted)', flexShrink: 0 }} />;
}

type SortField = 'name' | 'size' | 'mode' | 'modTime';

export function SshSftpView({ serverId, active }: SshSftpViewProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [homeDir, setHomeDir] = useState('/');
  const [currentPath, setCurrentPath] = useState('/');
  const [pathInput, setPathInput] = useState('/');
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [dragActive, setDragActive] = useState(false);

  const [editingFile, setEditingFile] = useState<{ path: string; name: string } | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorStatus, setEditorStatus] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadDir = useCallback(async (sid: string, targetPath: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api<{ path: string; entries: SftpEntry[] }>(
        `/api/ssh/sftp/${encodeURIComponent(sid)}/list?path=${encodeURIComponent(targetPath)}`,
        { cache: 'no-store' },
      );
      setCurrentPath(res.path);
      setPathInput(res.path);
      setEntries(res.entries);
      setSelectedPath(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to list directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  const connectSftp = useCallback(async () => {
    setConnecting(true);
    setError('');
    if (sessionIdRef.current) {
      void api(`/api/ssh/sftp/${encodeURIComponent(sessionIdRef.current)}/close`, { method: 'POST' }).catch(() => {});
      sessionIdRef.current = null;
    }
    try {
      const res = await api<{ sessionId: string; homeDir: string }>(
        `/api/ssh/servers/${encodeURIComponent(serverId)}/sftp/open`,
        { method: 'POST' },
      );
      sessionIdRef.current = res.sessionId;
      setSessionId(res.sessionId);
      setHomeDir(res.homeDir);
      await loadDir(res.sessionId, res.homeDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect SFTP.');
    } finally {
      setConnecting(false);
    }
  }, [serverId, loadDir]);

  const hasActivatedRef = useRef(false);

  useEffect(() => {
    if (!active || hasActivatedRef.current) return;
    hasActivatedRef.current = true;
    void connectSftp();
  }, [active, connectSftp]);

  useEffect(() => {
    return () => {
      if (sessionIdRef.current) {
        void api(`/api/ssh/sftp/${encodeURIComponent(sessionIdRef.current)}/close`, { method: 'POST' }).catch(() => {});
        sessionIdRef.current = null;
      }
    };
  }, []);

  const sortedEntries = useMemo(() => {
    return [...entries].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
      } else if (sortField === 'size') {
        cmp = a.size - b.size;
      } else if (sortField === 'mode') {
        cmp = a.mode.localeCompare(b.mode);
      } else {
        cmp = a.modTime.localeCompare(b.modTime);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [entries, sortField, sortDir]);

  const selectedEntry = sortedEntries.find((e) => e.path === selectedPath) ?? null;

  function toggleSort(field: SortField) {
    if (sortField === field) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortField(field);
      setSortDir('asc');
    }
  }

  function navigateUp() {
    if (!sessionId || currentPath === '/') return;
    const idx = currentPath.lastIndexOf('/');
    const parent = idx <= 0 ? '/' : currentPath.slice(0, idx);
    void loadDir(sessionId, parent);
  }

  async function openEditor(entry: SftpEntry) {
    if (!sessionId || entry.isDir) return;
    setError('');
    try {
      const res = await api<{ content: string }>(
        `/api/ssh/sftp/${encodeURIComponent(sessionId)}/read?path=${encodeURIComponent(entry.path)}`,
        { cache: 'no-store' },
      );
      setEditingFile({ path: entry.path, name: entry.name });
      setEditorContent(res.content);
      setEditorStatus('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open file.');
    }
  }

  async function saveEditor() {
    if (!sessionId || !editingFile || editorSaving) return;
    setEditorSaving(true);
    setEditorStatus('');
    try {
      await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/write`, {
        method: 'PUT',
        body: JSON.stringify({ path: editingFile.path, content: editorContent }),
      });
      setEditorStatus('Saved');
      await loadDir(sessionId, currentPath);
    } catch (err) {
      setEditorStatus(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setEditorSaving(false);
    }
  }

  async function handleMkdir() {
    if (!sessionId) return;
    const name = window.prompt('New folder name:');
    if (!name?.trim()) return;
    const target = currentPath === '/' ? `/${name.trim()}` : `${currentPath}/${name.trim()}`;
    await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ path: target }),
    });
    await loadDir(sessionId, currentPath);
  }

  async function handleNewFile() {
    if (!sessionId) return;
    const name = window.prompt('New file name:');
    if (!name?.trim()) return;
    const target = currentPath === '/' ? `/${name.trim()}` : `${currentPath}/${name.trim()}`;
    await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/write`, {
      method: 'PUT',
      body: JSON.stringify({ path: target, content: '' }),
    });
    await loadDir(sessionId, currentPath);
    setEditingFile({ path: target, name: name.trim() });
    setEditorContent('');
    setEditorStatus('');
  }

  async function handleRename(entry: SftpEntry) {
    if (!sessionId) return;
    const nextName = window.prompt('Rename to:', entry.name);
    if (!nextName?.trim() || nextName.trim() === entry.name) return;
    const dir = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/';
    const nextPath = dir === '/' ? `/${nextName.trim()}` : `${dir}/${nextName.trim()}`;
    await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/rename`, {
      method: 'POST',
      body: JSON.stringify({ oldPath: entry.path, newPath: nextPath }),
    });
    await loadDir(sessionId, currentPath);
  }

  async function handleDelete(entry: SftpEntry) {
    if (!sessionId) return;
    if (!window.confirm(`Delete ${entry.isDir ? 'folder' : 'file'} "${entry.name}"?`)) return;
    await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/delete`, {
      method: 'POST',
      body: JSON.stringify({ path: entry.path, isDir: entry.isDir }),
    });
    await loadDir(sessionId, currentPath);
  }

  function handleDownload(entry: SftpEntry) {
    if (!sessionId || entry.isDir) return;
    window.open(
      `/api/ssh/sftp/${encodeURIComponent(sessionId)}/download?path=${encodeURIComponent(entry.path)}`,
      '_blank',
    );
  }

  async function uploadFiles(files: FileList | null) {
    if (!sessionId || !files || files.length === 0) return;
    setLoading(true);
    setError('');
    try {
      for (const file of Array.from(files)) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        await api(`/api/ssh/sftp/${encodeURIComponent(sessionId)}/upload`, {
          method: 'POST',
          body: JSON.stringify({
            dirPath: currentPath,
            filename: file.name,
            contentBase64: btoa(binary),
          }),
        });
      }
      await loadDir(sessionId, currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setLoading(false);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!sessionId || sortedEntries.length === 0) return;
    if (e.key === 'F5') {
      e.preventDefault();
      void loadDir(sessionId, currentPath);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      navigateUp();
    } else if (e.key === 'Delete' && selectedEntry) {
      e.preventDefault();
      void handleDelete(selectedEntry);
    } else if (e.key === 'F2' && selectedEntry) {
      e.preventDefault();
      void handleRename(selectedEntry);
    } else if (e.key === 'Enter' && selectedEntry) {
      e.preventDefault();
      openEntry(selectedEntry);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = sortedEntries.findIndex((item) => item.path === selectedPath);
      const nextIdx = idx < 0 ? 0 : e.key === 'ArrowDown' ? Math.min(sortedEntries.length - 1, idx + 1) : Math.max(0, idx - 1);
      setSelectedPath(sortedEntries[nextIdx].path);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    void uploadFiles(e.dataTransfer.files);
  }

  function openEntry(entry: SftpEntry) {
    if (!sessionId) return;
    if (entry.isDir) void loadDir(sessionId, entry.path);
    else void openEditor(entry);
  }

  return (
    <div className="ssh-sftp" hidden={!active}>
      <div className="ssh-sftp-toolbar">
        <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId} onClick={() => sessionId && void loadDir(sessionId, homeDir)} title="Home">
          <Home size={14} />
        </button>
        <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId || currentPath === '/'} onClick={navigateUp} title="Up">
          <ArrowUp size={14} />
        </button>

        <form
          className="ssh-path-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (sessionId && pathInput.trim()) void loadDir(sessionId, pathInput.trim());
          }}
        >
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            aria-label="Remote path"
          />
        </form>

        <div className="ssh-sftp-actions">
          <button type="button" className="ui-button ssh-open-entry" disabled={!selectedEntry || !sessionId} onClick={() => selectedEntry && openEntry(selectedEntry)}>Open</button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={connecting} onClick={() => void connectSftp()} title="Reconnect SFTP" aria-label="Reconnect SFTP">
            <PlugZap size={14} />
          </button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId || loading} onClick={() => sessionId && void loadDir(sessionId, currentPath)} title="Refresh (F5)">
            <RefreshCw size={14} className={loading ? 'ssh-spin' : ''} />
          </button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId} onClick={() => void handleMkdir()} title="New folder">
            <FolderPlus size={14} />
          </button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId} onClick={() => void handleNewFile()} title="New file">
            <FilePlus size={14} />
          </button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={!sessionId} onClick={() => fileInputRef.current?.click()} title="Upload file">
            <Upload size={14} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              void uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button type="button" className="ui-button ssh-icon-btn" disabled={!selectedEntry || selectedEntry.isDir} onClick={() => selectedEntry && handleDownload(selectedEntry)} title="Download">
            <Download size={14} />
          </button>
          <button type="button" className="ui-button ssh-icon-btn" disabled={!selectedEntry} onClick={() => selectedEntry && void handleRename(selectedEntry)} title="Rename (F2)">
            <Pencil size={14} />
          </button>
          <button type="button" className="ui-button settings-danger ssh-icon-btn" disabled={!selectedEntry} onClick={() => selectedEntry && void handleDelete(selectedEntry)} title="Delete (Del)">
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {error && <p className="chat-error ssh-sftp-error" role="alert">{error}</p>}

      <div
        className="ssh-sftp-table-wrap"
        data-drag={dragActive}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
      >
        {connecting ? (
          <div className="ssh-empty">Opening SFTP session…</div>
        ) : (
          <table className="settings-table ssh-sftp-table">
            <thead>
              <tr>
                <th onClick={() => toggleSort('name')} className="ssh-sortable">Name</th>
                <th onClick={() => toggleSort('size')} className="ssh-sortable">Size</th>
                <th onClick={() => toggleSort('mode')} className="ssh-sortable">Mode</th>
                <th onClick={() => toggleSort('modTime')} className="ssh-sortable">Modified</th>
              </tr>
            </thead>
            <tbody>
              {sortedEntries.length === 0 ? (
                <tr>
                  <td colSpan={4}>
                    <div className="ssh-empty">Empty directory (drop files here to upload)</div>
                  </td>
                </tr>
              ) : (
                sortedEntries.map((entry) => (
                  <tr
                    key={entry.path}
                    data-selected={entry.path === selectedPath}
                    onClick={() => setSelectedPath(entry.path)}
                    onDoubleClick={() => openEntry(entry)}
                  >
                    <td>
                      <div className="ssh-sftp-name">
                        {renderEntryIcon(entry)}
                        <span>{entry.name}</span>
                      </div>
                    </td>
                    <td><code>{formatSize(entry.size, entry.isDir)}</code></td>
                    <td><code>{entry.mode}</code></td>
                    <td><small>{entry.modTime ? new Date(entry.modTime).toLocaleString() : '—'}</small></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      {editingFile && (
        <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setEditingFile(null); }}>
          <div className="ssh-editor-modal" role="dialog" aria-modal="true" aria-label={editingFile.name}>
            <header className="ssh-modal-header">
              <div className="ssh-editor-title">
                <strong>{editingFile.name}</strong>
                <code>{editingFile.path}</code>
              </div>
              <div className="ssh-terminal-actions">
                {editorStatus && <span className="settings-status" data-tone={editorStatus === 'Saved' ? 'positive' : 'danger'}>{editorStatus}</span>}
                <button type="button" className="ui-button popup-btn popup-btn-confirm" disabled={editorSaving} title="Save (Ctrl+S)" aria-label="Save file" onClick={() => void saveEditor()}>
                  <Check size={16} />
                </button>
                <button type="button" className="ui-button popup-btn popup-btn-cancel" title="Close editor" aria-label="Close editor" onClick={() => setEditingFile(null)}>
                  <X size={15} />
                </button>
              </div>
            </header>
            <textarea
              className="ssh-editor-textarea"
              value={editorContent}
              onChange={(e) => setEditorContent(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void saveEditor();
                }
              }}
              spellCheck={false}
            />
          </div>
        </div>
      )}
    </div>
  );
}
