import { useState, type FormEvent } from 'react';
import { Check, ChevronDown, Cloud, Eye, EyeOff, Server, X } from 'lucide-react';
import {
  SSH_COLOR_OPTIONS,
  type SshAuthMethod,
  type SshConnectionType,
  type SshServer,
  type SshServerPayload,
} from './types';

interface SshServerModalProps {
  server: SshServer | null;
  onClose: () => void;
  onSave: (payload: SshServerPayload, serverId?: string) => Promise<void>;
}

export function SshServerModal({ server, onClose, onSave }: SshServerModalProps) {
  const [name, setName] = useState(server?.name ?? '');
  const [connectionType, setConnectionType] = useState<SshConnectionType>(server?.connectionType ?? 'direct');
  const [host, setHost] = useState(server?.host ?? '');
  const [port, setPort] = useState(server?.port ?? 22);
  const [cfHostname, setCfHostname] = useState(server?.cfHostname ?? '');
  const [colorToken, setColorToken] = useState(server?.colorToken ?? 'c1');
  const [tagsText, setTagsText] = useState((server?.tags ?? []).join(', '));
  const [description, setDescription] = useState(server?.description ?? '');
  const [sshUser, setSshUser] = useState(server?.sshUser ?? 'root');
  const [authMethod, setAuthMethod] = useState<SshAuthMethod>(server?.authMethod ?? 'key');

  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const payload: SshServerPayload = {
        name: name.trim(),
        connectionType,
        host: connectionType === 'direct' ? host.trim() : '',
        port: Number(port) || 22,
        cfHostname: connectionType === 'cloudflare' ? cfHostname.trim() : '',
        sshUser: sshUser.trim(),
        authMethod,
        colorToken,
        tags: tagsText.split(',').map((t) => t.trim()).filter(Boolean),
        description: description.trim(),
      };
      if (password) payload.password = password;
      if (privateKey.trim()) payload.privateKey = privateKey;
      if (passphrase) payload.passphrase = passphrase;

      await onSave(payload, server?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save SSH server.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="ssh-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ssh-modal" role="dialog" aria-modal="true" aria-labelledby="ssh-modal-title">
        <header className="ssh-modal-header">
          <strong id="ssh-modal-title">{server ? 'Edit SSH server' : 'Add SSH server'}</strong>
          <button type="button" className="ui-button ssh-icon-btn" aria-label="Close" onClick={onClose}>
            <X size={15} />
          </button>
        </header>

        <form className="ssh-modal-body" onSubmit={handleSubmit}>
          {error && <p className="chat-error" role="alert">{error}</p>}

          <div className="ssh-form-grid">
            <label className="ssh-field ssh-field-full">
              <span>Server name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. VPS SM6115"
                required
              />
            </label>

            <div className="ssh-field ssh-field-full">
              <span>Color</span>
              <div className="ssh-color-row">
                {SSH_COLOR_OPTIONS.map((c) => {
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
              <span>Connection type</span>
              <div className="ssh-conn-toggle" role="group" aria-label="Connection type">
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={connectionType === 'direct'}
                  onClick={() => setConnectionType('direct')}
                >
                  <Server size={14} /> Direct SSH
                </button>
                <button
                  type="button"
                  className="ssh-conn-btn"
                  data-active={connectionType === 'cloudflare'}
                  onClick={() => setConnectionType('cloudflare')}
                >
                  <Cloud size={14} /> Cloudflare Tunnel
                </button>
              </div>
            </div>

            {connectionType === 'cloudflare' ? (
              <div className="ssh-field ssh-field-full">
                <span>Cloudflare Tunnel hostname</span>
                <input
                  type="text"
                  value={cfHostname}
                  onChange={(e) => setCfHostname(e.target.value)}
                  placeholder="vps-sm6115.moonio.vn"
                  required
                />
                <small className="ssh-field-hint">
                  VPS automatically runs <code>cloudflared access tcp</code> on an ephemeral loopback port; no Windows bridge needed.
                </small>
              </div>
            ) : (
              <>
                <label className="ssh-field">
                  <span>Host / IP</span>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="192.168.1.10 or server.example.com"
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
              <span>SSH user</span>
              <input
                type="text"
                value={sshUser}
                onChange={(e) => setSshUser(e.target.value)}
                placeholder="root"
                required
              />
            </label>

            <label className="ssh-field">
              <span>Auth method</span>
              <span className="settings-select-wrap">
                <select
                  className="settings-select"
                  value={authMethod}
                  onChange={(e) => setAuthMethod(e.target.value as SshAuthMethod)}
                >
                  <option value="key">SSH Private Key</option>
                  <option value="password">SSH Password</option>
                </select>
                <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
              </span>
            </label>

            {authMethod === 'password' ? (
              <label className="ssh-field ssh-field-full">
                <span>SSH password</span>
                <div className="ssh-secret-wrap">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={server?.hasPassword ? 'Saved (leave blank to keep)' : 'Enter SSH password'}
                    required={!server?.hasPassword}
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
            ) : (
              <>
                <label className="ssh-field ssh-field-full">
                  <span>Private key (PEM / OpenSSH)</span>
                  <textarea
                    rows={4}
                    value={privateKey}
                    onChange={(e) => setPrivateKey(e.target.value)}
                    placeholder={
                      server?.hasPrivateKey
                        ? 'Saved (leave blank to keep existing key)'
                        : '-----BEGIN OPENSSH PRIVATE KEY-----\n...'
                    }
                    required={!server?.hasPrivateKey}
                  />
                </label>
                <label className="ssh-field ssh-field-full">
                  <span>Passphrase (optional)</span>
                  <div className="ssh-secret-wrap">
                    <input
                      type={showPassphrase ? 'text' : 'password'}
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={server?.hasPassphrase ? 'Saved (leave blank to keep)' : 'Key passphrase if encrypted'}
                    />
                    <button
                      type="button"
                      className="ui-button ssh-icon-btn"
                      onClick={() => setShowPassphrase((v) => !v)}
                      aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                    >
                      {showPassphrase ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </label>
              </>
            )}

            <label className="ssh-field">
              <span>Tags</span>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="prod, tunnel, web"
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
          </div>

          <footer className="ssh-modal-footer">
            <button type="button" className="ui-button settings-secondary ssh-icon-btn" onClick={onClose} disabled={submitting} title="Cancel" aria-label="Cancel">
              <X size={15} />
            </button>
            <button type="submit" className="ui-button settings-save ssh-icon-btn" disabled={submitting} title={server ? 'Save server' : 'Add server'} aria-label={server ? 'Save server' : 'Add server'}>
              <Check size={16} />
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
