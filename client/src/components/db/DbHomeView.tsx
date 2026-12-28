import { useState } from 'react';
import {
  ChevronDown,
  Cloud,
  Copy,
  Database,
  KeyRound,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { DbConnectionModal } from './DbConnectionModal';
import { DB_COLOR_OPTIONS, type DbConnection, type DbConnectionPayload } from './types';

interface DbHomeViewProps {
  connections: DbConnection[];
  loading: boolean;
  onRefresh: () => void;
  onOpenConnection: (conn: DbConnection) => void;
}

export function DbHomeView({ connections, loading, onRefresh, onOpenConnection }: DbHomeViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DbConnection | null>(null);
  const [colorPickerId, setColorPickerId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; text: string } | null>(null);

  const allTags = Array.from(new Set(connections.flatMap((c) => c.tags)));
  const filtered = connections.filter((c) => {
    const term = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !term ||
      c.name.toLowerCase().includes(term) ||
      c.host.toLowerCase().includes(term) ||
      c.cfHostname.toLowerCase().includes(term) ||
      c.dbUser.toLowerCase().includes(term) ||
      c.defaultDatabase.toLowerCase().includes(term);
    const matchesTag = !selectedTag || c.tags.includes(selectedTag);
    return matchesSearch && matchesTag;
  });

  async function handleSave(payload: DbConnectionPayload, id?: string) {
    if (id) {
      await api(`/api/db/connections/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await api('/api/db/connections', { method: 'POST', body: JSON.stringify(payload) });
    }
    onRefresh();
  }

  async function handleQuickColor(conn: DbConnection, colorToken: string) {
    setColorPickerId(null);
    await api(`/api/db/connections/${encodeURIComponent(conn.id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: conn.name,
        engine: conn.engine,
        connectionType: conn.connectionType,
        host: conn.host,
        port: conn.port,
        cfHostname: conn.cfHostname,
        sshServerId: conn.sshServerId,
        dbUser: conn.dbUser,
        defaultDatabase: conn.defaultDatabase,
        useSsl: conn.useSsl,
        colorToken,
        tags: conn.tags,
        description: conn.description,
      }),
    });
    onRefresh();
  }

  async function handleTest(conn: DbConnection) {
    if (testingId) return;
    setTestingId(conn.id);
    setTestResult(null);
    try {
      const res = await api<{ ok: boolean; latencyMs: number; version?: string }>(
        `/api/db/connections/${encodeURIComponent(conn.id)}/test`,
        { method: 'POST' },
      );
      setTestResult({ id: conn.id, ok: true, text: `OK (${res.latencyMs} ms)` });
    } catch (err) {
      setTestResult({ id: conn.id, ok: false, text: err instanceof Error ? err.message : 'Failed' });
    } finally {
      setTestingId(null);
    }
  }

  async function handleDuplicate(conn: DbConnection) {
    await api(`/api/db/connections/${encodeURIComponent(conn.id)}/duplicate`, { method: 'POST' });
    onRefresh();
  }

  async function handleDelete(conn: DbConnection) {
    if (!window.confirm(`Delete database connection "${conn.name}"?`)) return;
    await api(`/api/db/connections/${encodeURIComponent(conn.id)}`, { method: 'DELETE' });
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
              placeholder="Search connections, hosts, databases…"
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
          <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={onRefresh} disabled={loading} title="Refresh" aria-label="Refresh connections">
            <RefreshCw size={15} className={loading ? 'ssh-spin' : ''} />
          </button>
          <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => { setEditing(null); setModalOpen(true); }} title="Add connection" aria-label="Add connection">
            <Plus size={16} />
          </button>
        </div>
      </div>

      <div className="settings-table-wrap ssh-table-wrap">
        <table className="settings-table ssh-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Engine</th>
              <th>Endpoint / Tunnel</th>
              <th>User / DB</th>
              <th>Tags</th>
              <th className="ssh-actions-col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6}>
                  <div className="ssh-empty">
                    <Database size={26} />
                    <span>No database connections configured yet.</span>
                  </div>
                </td>
              </tr>
            ) : (
              filtered.map((c) => (
                <tr key={c.id} onDoubleClick={() => onOpenConnection(c)}>
                  <td>
                    <div className="ssh-name-cell">
                      <button
                        type="button"
                        className="ssh-color-dot"
                        style={{ backgroundColor: `var(--ssh-${c.colorToken || 'c3'})` }}
                        title="Change color"
                        onClick={(e) => {
                          e.stopPropagation();
                          setColorPickerId(colorPickerId === c.id ? null : c.id);
                        }}
                      />
                      {colorPickerId === c.id && (
                        <div className="ssh-color-popover" onClick={(e) => e.stopPropagation()}>
                          {DB_COLOR_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className="ssh-color-swatch"
                              style={{ backgroundColor: `var(--ssh-${opt.id})` }}
                              title={opt.name}
                              onClick={() => void handleQuickColor(c, opt.id)}
                            />
                          ))}
                        </div>
                      )}
                      <div>
                        <strong>{c.name}</strong>
                        {c.description && <span className="settings-table-sub">{c.description}</span>}
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className="settings-status ssh-inline-badge">
                      <Database size={11} /> {c.engine === 'postgres' ? 'PostgreSQL' : c.engine === 'mongodb' ? 'MongoDB' : 'MySQL'}
                    </span>
                  </td>
                  <td data-label="Endpoint">
                    {c.connectionType === 'cloudflare' ? (
                      <div className="ssh-endpoint-cell">
                        <span className="settings-status ssh-inline-badge ssh-cf-badge"><Cloud size={11} /> CF Tunnel</span>
                        <code>{c.cfHostname}</code>
                      </div>
                    ) : c.connectionType === 'ssh_tunnel' ? (
                      <div className="ssh-endpoint-cell">
                        <span className="settings-status ssh-inline-badge"><KeyRound size={11} /> SSH Tunnel</span>
                        <code>{c.host}:{c.port}</code>
                      </div>
                    ) : (
                      <code>{c.host}:{c.port}</code>
                    )}
                    {testResult?.id === c.id && (
                      <span className="settings-status ssh-test-badge" data-tone={testResult.ok ? 'positive' : 'danger'} title={testResult.text}>
                        {testResult.text}
                      </span>
                    )}
                  </td>
                  <td data-label="User / DB">
                    <code>{c.dbUser}</code>
                    {c.defaultDatabase && <span className="settings-table-sub"><code>{c.defaultDatabase}</code></span>}
                  </td>
                  <td>
                    <div className="ssh-tags-cell">
                      {c.tags.map((tag) => (
                        <span key={tag} className="settings-status">{tag}</span>
                      ))}
                    </div>
                  </td>
                  <td className="ssh-actions-col">
                    <div className="settings-table-actions ssh-row-actions">
                      <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => onOpenConnection(c)} title="Connect" aria-label={`Connect ${c.name}`}>
                        <Play size={14} />
                      </button>
                      <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => void handleTest(c)} disabled={testingId === c.id} title="Test connection" aria-label={`Test ${c.name}`}>
                        <Zap size={14} className={testingId === c.id ? 'ssh-spin' : ''} />
                      </button>
                      <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => { setEditing(c); setModalOpen(true); }} title="Edit" aria-label={`Edit ${c.name}`}>
                        <Pencil size={14} />
                      </button>
                      <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={() => void handleDuplicate(c)} title="Duplicate" aria-label={`Duplicate ${c.name}`}>
                        <Copy size={14} />
                      </button>
                      <button type="button" className="ui-button settings-danger ssh-icon-btn" onClick={() => void handleDelete(c)} title="Delete" aria-label={`Delete ${c.name}`}>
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
        <DbConnectionModal
          connection={editing}
          onClose={() => setModalOpen(false)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
