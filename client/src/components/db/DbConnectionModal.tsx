import { useEffect, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Cloud, Database, Eye, EyeOff, KeyRound, Server, X } from 'lucide-react';
import { api } from '../../lib/api';
import type { SshServer } from '../ssh/types';
import {
  DB_COLOR_OPTIONS,
  type DbConnection,
  type DbConnectionPayload,
  type DbConnectionType,
  type DbEngine,
} from './types';

interface DbConnectionModalProps {
  connection: DbConnection | null;
  onClose: () => void;
  onSave: (payload: DbConnectionPayload, id?: string) => Promise<void>;
}

export function DbConnectionModal({ connection, onClose, onSave }: DbConnectionModalProps) {
  const [name, setName] = useState(connection?.name ?? '');
  const [engine, setEngine] = useState<DbEngine>(connection?.engine ?? 'mysql');
  const [connectionType, setConnectionType] = useState<DbConnectionType>(connection?.connectionType ?? 'direct');
  const [host, setHost] = useState(connection?.host ?? '127.0.0.1');
  const [port, setPort] = useState(connection?.port ?? 3306);
  const [cfHostname, setCfHostname] = useState(connection?.cfHostname ?? '');
  const [sshServerId, setSshServerId] = useState<string>(connection?.sshServerId ?? '');
  const [sshServers, setSshServers] = useState<SshServer[]>([]);
  const [dbUser, setDbUser] = useState(connection?.dbUser ?? 'root');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [defaultDatabase, setDefaultDatabase] = useState(connection?.defaultDatabase ?? '');
  const [useSsl, setUseSsl] = useState(connection?.useSsl ?? false);
  const [colorToken, setColorToken] = useState(connection?.colorToken ?? 'c3');
  const [tagsText, setTagsText] = useState((connection?.tags ?? []).join(', '));
  const [description, setDescription] = useState(connection?.description ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ servers: SshServer[] }>('/api/ssh/servers', { cache: 'no-store' })
      .then((res) => setSshServers(res.servers))
      .catch(() => {});
  }, []);

  function switchEngine(next: DbEngine) {
    setEngine(next);
    if (!connection) {
      setPort(next === 'postgres' ? 5432 : next === 'mongodb' ? 27017 : 3306);
      setDbUser((prev) => {
        if (next === 'mongodb') return '';
        if (!prev || prev === 'root' || prev === 'postgres') return next === 'postgres' ? 'postgres' : 'root';
        return prev;
      });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const payload: DbConnectionPayload = {
        name: name.trim(),
        engine,
        connectionType,
        host: connectionType === 'cloudflare' ? '' : host.trim() || '127.0.0.1',
        port: Number(port) || (engine === 'postgres' ? 5432 : 3306),
        cfHostname: connectionType === 'cloudflare' ? cfHostname.trim() : '',
        sshServerId: connectionType === 'ssh_tunnel' ? sshServerId || null : null,
        dbUser: dbUser.trim(),
        defaultDatabase: defaultDatabase.trim(),
        useSsl,
        colorToken,
        tags: tagsText.split(',').map((t) => t.trim()).filter(Boolean),
        description: description.trim(),
      };
      if (password) payload.password = password;
      await onSave(payload, connection?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save database connection.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ssh-modal" role="dialog" aria-modal="true" aria-labelledby="db-modal-title">
        <header className="ssh-modal-header">
          <strong id="db-modal-title">{connection ? 'Edit database connection' : 'Add database connection'}</strong>
          <button type="button" className="ui-button popup-btn popup-btn-cancel" aria-label="Close" onClick={onClose}>
            <X size={15} />
          </button>
        </header>

        <form className="ssh-modal-body" onSubmit={handleSubmit}>
          {error && <p className="chat-error" role="alert">{error}</p>}

          <div className="ssh-form-grid">
            <label className="ssh-field ssh-field-full">
              <span>Connection name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Moonio Production MySQL"
                required
              />
            </label>

            <div className="ssh-field ssh-field-full">
              <span>Color</span>
              <div className="ssh-color-row">
                {DB_COLOR_OPTIONS.map((c) => {
                  const active = colorToken === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className="ssh-color-swatch"
                      data-active={active}
                      style={{ backgroundColor: `var(--ssh-${c.id})` }}
                      onClick={() => setColorToken(c.id)}
                      title={c.name}
                      aria-label={c.name}
                    >
                      {active && <Check size={12} />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ssh-field ssh-field-full">
              <span>Database engine</span>
              <div className="db-conn-toggle-3" role="group" aria-label="Database engine">
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={engine === 'mysql'}
                  onClick={() => switchEngine('mysql')}
                >
                  <Database size={14} /> MySQL
                </button>
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={engine === 'postgres'}
                  onClick={() => switchEngine('postgres')}
                >
                  <Database size={14} /> PostgreSQL
                </button>
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={engine === 'mongodb'}
                  onClick={() => switchEngine('mongodb')}
                >
                  <Database size={14} /> MongoDB
                </button>
              </div>
            </div>

            <div className="ssh-field ssh-field-full">
              <span>Network / Tunnel</span>
              <div className="db-conn-toggle-3" role="group" aria-label="Connection type">
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={connectionType === 'direct'}
                  onClick={() => setConnectionType('direct')}
                >
                  <Server size={13} /> Direct
                </button>
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={connectionType === 'cloudflare'}
                  onClick={() => setConnectionType('cloudflare')}
                >
                  <Cloud size={13} /> Cloudflare
                </button>
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={connectionType === 'ssh_tunnel'}
                  onClick={() => setConnectionType('ssh_tunnel')}
                >
                  <KeyRound size={13} /> SSH Tunnel
                </button>
              </div>
            </div>

            {connectionType === 'cloudflare' && (
              <div className="ssh-field ssh-field-full">
                <span>Cloudflare Tunnel hostname</span>
                <input
                  type="text"
                  value={cfHostname}
                  onChange={(e) => setCfHostname(e.target.value)}
                  placeholder="db-sm6115.moonio.vn"
                  required
                />
                <small className="ssh-field-hint">
                  VPS runs <code>cloudflared access tcp</code> automatically on loopback.
                </small>
              </div>
            )}

            {connectionType === 'ssh_tunnel' && (
              <label className="ssh-field ssh-field-full">
                <span>SSH jump server (supports Cloudflare Tunnel SSH)</span>
                <span className="settings-select-wrap">
                  <select
                    className="settings-select"
                    value={sshServerId}
                    onChange={(e) => setSshServerId(e.target.value)}
                    required
                  >
                    <option value="">Select saved SSH server…</option>
                    {sshServers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.connectionType === 'cloudflare' ? `CF: ${s.cfHostname}` : `${s.host}:${s.port}`})
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                </span>
              </label>
            )}

            {connectionType !== 'cloudflare' && (
              <>
                <label className="ssh-field">
                  <span>{connectionType === 'ssh_tunnel' ? 'Remote DB host (on VPS)' : 'Host / IP'}</span>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="127.0.0.1"
                    required
                  />
                </label>
                <label className="ssh-field">
                  <span>Port</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    required
                  />
                </label>
              </>
            )}

            <label className="ssh-field">
              <span>Database user</span>
              <input
                type="text"
                value={dbUser}
                onChange={(e) => setDbUser(e.target.value)}
                placeholder={engine === 'mongodb' ? 'Optional for MongoDB' : undefined}
                required={engine !== 'mongodb'}
              />
            </label>

            <label className="ssh-field">
              <span>Default database</span>
              <input
                type="text"
                value={defaultDatabase}
                onChange={(e) => setDefaultDatabase(e.target.value)}
                placeholder={engine === 'postgres' ? 'postgres' : 'Optional'}
              />
            </label>

            <label className="ssh-field ssh-field-full">
              <span>Password</span>
              <div className="ssh-secret-wrap">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={connection?.hasPassword ? 'Saved (leave blank to keep)' : 'Enter DB password (optional)'}
                />
                <button
                  type="button"
                  className="ui-button ssh-icon-btn"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>

            <label className="ssh-field">
              <span>Tags</span>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="prod, mysql, tunnel"
              />
            </label>

            <label className="ssh-field">
              <span>Description</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional note"
              />
            </label>

            <label className="settings-toggle ssh-field-full">
              <input type="checkbox" checked={useSsl} onChange={(e) => setUseSsl(e.target.checked)} />
              Use TLS / SSL
            </label>
          </div>

          <footer className="ssh-modal-footer">
            <button type="button" className="ui-button popup-btn popup-btn-cancel" onClick={onClose} disabled={submitting} title="Cancel" aria-label="Cancel">
              <X size={15} />
            </button>
            <button type="submit" className="ui-button popup-btn popup-btn-confirm" disabled={submitting} title={connection ? 'Save connection' : 'Add connection'} aria-label={connection ? 'Save connection' : 'Add connection'}>
              <Check size={16} />
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
