import { useState } from 'react';
import {
  ChevronDown,
  Cloud,
  Copy,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { SshServerModal } from './SshServerModal';
import { SSH_COLOR_OPTIONS, type SshServer, type SshServerPayload } from './types';

interface SshHomeViewProps {
  servers: SshServer[];
  loading: boolean;
  onRefresh: () => void;
  onOpenServer: (server: SshServer) => void;
}

export function SshHomeView({ servers, loading, onRefresh, onOpenServer }: SshHomeViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<SshServer | null>(null);
  const [colorPickerId, setColorPickerId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; text: string } | null>(null);

  const allTags = Array.from(new Set(servers.flatMap((s) => s.tags)));

  const filtered = servers.filter((s) => {
    const term = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !term ||
      s.name.toLowerCase().includes(term) ||
      s.host.toLowerCase().includes(term) ||
      s.cfHostname.toLowerCase().includes(term) ||
      s.sshUser.toLowerCase().includes(term);
    const matchesTag = !selectedTag || s.tags.includes(selectedTag);
    return matchesSearch && matchesTag;
  });

  async function handleSave(payload: SshServerPayload, serverId?: string) {
    if (serverId) {
      await api(`/api/ssh/servers/${encodeURIComponent(serverId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    } else {
      await api('/api/ssh/servers', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    }
    onRefresh();
  }

  async function handleQuickColor(server: SshServer, colorToken: string) {
    setColorPickerId(null);
    await api(`/api/ssh/servers/${encodeURIComponent(server.id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: server.name,
        connectionType: server.connectionType,
        host: server.host,
        port: server.port,
        cfHostname: server.cfHostname,
        sshUser: server.sshUser,
        authMethod: server.authMethod,
        colorToken,
        tags: server.tags,
        description: server.description,
      }),
    });
    onRefresh();
  }

  async function handleTest(server: SshServer) {
    if (testingId) return;
    setTestingId(server.id);
    setTestResult(null);
    try {
      const res = await api<{ ok: boolean; latencyMs: number }>(
        `/api/ssh/servers/${encodeURIComponent(server.id)}/test`,
        { method: 'POST' },
      );
      setTestResult({ id: server.id, ok: true, text: `OK (${res.latencyMs} ms)` });
    } catch (err) {
      setTestResult({
        id: server.id,
        ok: false,
        text: err instanceof Error ? err.message : 'Failed',
      });
    } finally {
      setTestingId(null);
    }
  }

  async function handleDuplicate(server: SshServer) {
    await api(`/api/ssh/servers/${encodeURIComponent(server.id)}/duplicate`, { method: 'POST' });
    onRefresh();
  }

  async function handleDelete(server: SshServer) {
    if (!window.confirm(`Delete SSH server "${server.name}"?`)) return;
    await api(`/api/ssh/servers/${encodeURIComponent(server.id)}`, { method: 'DELETE' });
    onRefresh();
  }

  return (
    <div className="ssh-home" onClick={() => setColorPickerId(null)}>
      <div className="ssh-home-bar">
        <div className="ssh-home-filters">
          <div className="settings-search ssh-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search servers, hosts, tunnels…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          {allTags.length > 0 && (
            <span className="settings-select-wrap ssh-tag-filter">
              <select
                className="settings-select"
                value={selectedTag}
                onChange={(e) => setSelectedTag(e.target.value)}
                aria-label="Filter by tag"
              >
                <option value="">All tags</option>
                {allTags.map((tag) => (
                  <option key={tag} value={tag}>{tag}</option>
                ))}
              </select>
              <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
            </span>
          )}
        </div>

        <div className="ssh-home-actions">
          <button
            type="button"
            className="ui-button settings-secondary ssh-icon-btn"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh"
            aria-label="Refresh servers"
          >
            <RefreshCw size={15} className={loading ? 'ssh-spin' : ''} />
          </button>
          <button
            type="button"
            className="ui-button settings-secondary ssh-icon-btn"
            onClick={() => { setEditingServer(null); setModalOpen(true); }}
            title="Add server"
            aria-label="Add server"
          >
            <Plus size={16} />
          </button>
        </div>
      </div>

      <div className="settings-table-wrap ssh-table-wrap">
        <table className="settings-table ssh-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Endpoint / Tunnel</th>
              <th>User</th>
              <th>Auth</th>
              <th>Tags</th>
              <th className="ssh-actions-col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6}>
                  <div className="ssh-empty">
                    <Server size={26} />
                    <span>No SSH servers configured yet.</span>
                  </div>
                </td>
              </tr>
            ) : (
              filtered.map((s) => (
                <tr key={s.id} onDoubleClick={() => onOpenServer(s)}>
                  <td>
                    <div className="ssh-name-cell">
                      <button
                        type="button"
                        className="ssh-color-dot"
                        style={{ backgroundColor: `var(--ssh-${s.colorToken || 'c1'})` }}
                        title="Change color"
                        onClick={(e) => {
                          e.stopPropagation();
                          setColorPickerId(colorPickerId === s.id ? null : s.id);
                        }}
                      />
                      {colorPickerId === s.id && (
                        <div className="ssh-color-popover" onClick={(e) => e.stopPropagation()}>
                          {SSH_COLOR_OPTIONS.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              className="ssh-color-swatch"
                              style={{ backgroundColor: `var(--ssh-${c.id})` }}
                              title={c.name}
                              onClick={() => void handleQuickColor(s, c.id)}
                            />
                          ))}
                        </div>
                      )}
                      <div>
                        <strong>{s.name}</strong>
                        {s.description && <span className="settings-table-sub">{s.description}</span>}
                      </div>
                    </div>
                  </td>
                  <td>
                    {s.connectionType === 'cloudflare' ? (
                      <div className="ssh-endpoint-cell">
                        <span className="settings-status ssh-inline-badge ssh-cf-badge"><Cloud size={11} /> CF Tunnel</span>
                        <code>{s.cfHostname}</code>
                      </div>
                    ) : (
                      <code>{s.host}:{s.port}</code>
                    )}
                    {testingId === s.id ? (
                      <span className="settings-status ssh-test-badge">Testing…</span>
                    ) : testResult?.id === s.id && (
                      <span
                        className="settings-status ssh-test-badge"
                        data-tone={testResult.ok ? 'positive' : 'danger'}
                        title={testResult.text}
                      >
                        {testResult.text}
                      </span>
                    )}
                  </td>
                  <td><code>{s.sshUser}</code></td>
                  <td>
                    <span className="settings-status ssh-inline-badge">
                      <KeyRound size={11} /> {s.authMethod === 'password' ? 'Password' : 'Key'}
                    </span>
                  </td>
                  <td>
                    <div className="ssh-tags-cell">
                      {s.tags.map((tag) => (
                        <span key={tag} className="settings-status">{tag}</span>
                      ))}
                    </div>
                  </td>
                  <td className="ssh-actions-col">
                    <div className="settings-table-actions ssh-row-actions">
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => onOpenServer(s)}
                        title="Connect (Terminal + SFTP)"
                        aria-label={`Connect ${s.name}`}
                      >
                        <Play size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => void handleTest(s)}
                        disabled={testingId === s.id}
                        aria-busy={testingId === s.id}
                        title={testingId === s.id ? 'Testing connection…' : 'Test connection'}
                        aria-label={testingId === s.id ? `Testing ${s.name}` : `Test ${s.name}`}
                      >
                        {testingId === s.id ? <Loader2 size={14} className="ssh-spin" /> : <Zap size={14} />}
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => { setEditingServer(s); setModalOpen(true); }}
                        title="Edit"
                        aria-label={`Edit ${s.name}`}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-secondary ssh-icon-btn"
                        onClick={() => void handleDuplicate(s)}
                        title="Duplicate"
                        aria-label={`Duplicate ${s.name}`}
                      >
                        <Copy size={14} />
                      </button>
                      <button
                        type="button"
                        className="ui-button settings-danger ssh-icon-btn"
                        onClick={() => void handleDelete(s)}
                        title="Delete"
                        aria-label={`Delete ${s.name}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <SshServerModal
          server={editingServer}
          onClose={() => setModalOpen(false)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
