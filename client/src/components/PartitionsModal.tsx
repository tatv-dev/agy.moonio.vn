import { useEffect, useState, type FormEvent } from 'react';
import {
  X,
  Plus,
  Trash2,
  Shield,
  KeyRound,
  ScrollText,
  FolderLock,
  Terminal,
  Play,
  Square,
  ExternalLink,
  Copy,
  Check,
  Send,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { AllowedRoot, AuditLog, AuthUser } from '../lib/types';

export type SecurityModalTab = 'partitions' | 'agy-auth' | 'password' | 'audit';

interface AgyAuthStatus {
  state: 'idle' | 'awaiting_auth' | 'completed' | 'failed';
  authUrl: string | null;
  expectedPort: number | null;
  logs: string[];
  exitCode: number | null;
  error: string | null;
}

interface PartitionsModalProps {
  user: AuthUser;
  roots: AllowedRoot[];
  initialTab?: SecurityModalTab;
  onRootsUpdated: (roots: AllowedRoot[]) => void;
  onClose: () => void;
}

export function PartitionsModal({
  user,
  roots,
  initialTab = 'partitions',
  onRootsUpdated,
  onClose,
}: PartitionsModalProps) {
  const [tab, setTab] = useState<SecurityModalTab>(initialTab);
  const [label, setLabel] = useState('');
  const [newPath, setNewPath] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [agyAuth, setAgyAuth] = useState<AgyAuthStatus | null>(null);
  const [agyLoading, setAgyLoading] = useState(false);
  const [callbackInput, setCallbackInput] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (tab === 'audit' && user.role === 'admin') {
      api<{ logs: AuditLog[] }>('/api/auth/audit-logs')
        .then((res) => setAuditLogs(res.logs))
        .catch(() => {});
    }
    if (tab === 'agy-auth' && user.role === 'admin') {
      api<AgyAuthStatus>('/api/agy/auth/status')
        .then(setAgyAuth)
        .catch(() => {});
    }
  }, [tab, user.role]);

  useEffect(() => {
    if (tab !== 'agy-auth' || user.role !== 'admin' || agyAuth?.state !== 'awaiting_auth') {
      return;
    }
    const timer = setInterval(() => {
      api<AgyAuthStatus>('/api/agy/auth/status')
        .then(setAgyAuth)
        .catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [tab, user.role, agyAuth?.state]);

  async function handleAddRoot(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await api<{ roots: AllowedRoot[] }>('/api/roots', {
        method: 'POST',
        body: JSON.stringify({ label: label.trim() || undefined, path: newPath.trim() }),
      });
      onRootsUpdated(res.roots);
      setLabel('');
      setNewPath('');
      setStatusMsg('Allowed partition added.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to add partition');
    }
  }

  async function handleDeleteRoot(id: string) {
    setErrorMsg('');
    try {
      const res = await api<{ roots: AllowedRoot[] }>(`/api/roots/${id}`, { method: 'DELETE' });
      onRootsUpdated(res.roots);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to remove partition');
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setStatusMsg('Password updated. Other sessions revoked.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update password');
    }
  }

  async function handleStartAgyAuth() {
    setErrorMsg('');
    setStatusMsg('');
    setAgyLoading(true);
    try {
      const res = await api<AgyAuthStatus>('/api/agy/auth/start', { method: 'POST' });
      setAgyAuth(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to start agy login');
    } finally {
      setAgyLoading(false);
    }
  }

  async function handleCancelAgyAuth() {
    setErrorMsg('');
    try {
      const res = await api<AgyAuthStatus>('/api/agy/auth/cancel', { method: 'POST' });
      setAgyAuth(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to cancel agy login');
    }
  }

  async function handleSubmitCallback(e: FormEvent) {
    e.preventDefault();
    if (!callbackInput.trim()) return;
    setErrorMsg('');
    setStatusMsg('');
    setAgyLoading(true);
    try {
      const res = await api<{ ok: boolean; mode: string; status?: number }>(
        '/api/agy/auth/callback',
        {
          method: 'POST',
          body: JSON.stringify({ input: callbackInput.trim() }),
        },
      );
      setCallbackInput('');
      setStatusMsg(
        res.mode === 'loopback'
          ? `Callback relayed to localhost (HTTP ${res.status ?? 200}).`
          : 'Authorization code sent to agy.',
      );
      const latest = await api<AgyAuthStatus>('/api/agy/auth/status');
      setAgyAuth(latest);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Callback failed');
    } finally {
      setAgyLoading(false);
    }
  }

  function handleCopyAuthUrl() {
    if (!agyAuth?.authUrl) return;
    navigator.clipboard.writeText(agyAuth.authUrl).then(() => {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1500);
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.7)' }}
    >
      <div
        className="w-full max-w-2xl border max-h-[85vh] flex flex-col"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <Shield size={16} style={{ color: 'var(--accent)' }} />
            <h2 className="text-sm font-semibold">Security & Directory Partitions</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 cursor-pointer"
            style={{ color: 'var(--muted)' }}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex border-b px-4 gap-4 overflow-x-auto" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={() => {
              setTab('partitions');
              setErrorMsg('');
              setStatusMsg('');
            }}
            className="py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 cursor-pointer shrink-0"
            style={{
              borderColor: tab === 'partitions' ? 'var(--accent)' : 'transparent',
              color: tab === 'partitions' ? 'var(--text)' : 'var(--muted)',
            }}
          >
            <FolderLock size={14} />
            <span>Allowed Partitions</span>
          </button>
          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => {
                setTab('agy-auth');
                setErrorMsg('');
                setStatusMsg('');
              }}
              className="py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 cursor-pointer shrink-0"
              style={{
                borderColor: tab === 'agy-auth' ? 'var(--accent)' : 'transparent',
                color: tab === 'agy-auth' ? 'var(--text)' : 'var(--muted)',
              }}
            >
              <Terminal size={14} />
              <span>AGY Login</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTab('password');
              setErrorMsg('');
              setStatusMsg('');
            }}
            className="py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 cursor-pointer shrink-0"
            style={{
              borderColor: tab === 'password' ? 'var(--accent)' : 'transparent',
              color: tab === 'password' ? 'var(--text)' : 'var(--muted)',
            }}
          >
            <KeyRound size={14} />
            <span>Password</span>
          </button>
          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => {
                setTab('audit');
                setErrorMsg('');
                setStatusMsg('');
              }}
              className="py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 cursor-pointer"
              style={{
                borderColor: tab === 'audit' ? 'var(--accent)' : 'transparent',
                color: tab === 'audit' ? 'var(--text)' : 'var(--muted)',
              }}
            >
              <ScrollText size={14} />
              <span>Audit Logs</span>
            </button>
          )}
        </div>

        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          {errorMsg && (
            <div className="p-2.5 border text-xs" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="p-2.5 border text-xs" style={{ borderColor: 'var(--success)', color: 'var(--success)' }}>
              {statusMsg}
            </div>
          )}

          {tab === 'partitions' && (
            <div className="space-y-4">
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                The web console, file editor, Git operations, and Antigravity sessions are jailed strictly inside these VPS directory partitions.
              </p>

              <div className="border divide-y" style={{ borderColor: 'var(--border)' }}>
                {roots.map((r) => (
                  <div
                    key={r.id}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium flex items-center gap-2">
                        <span>{r.label}</span>
                        <span
                          className="px-1.5 py-0.5 text-[10px] font-mono border"
                          style={{
                            borderColor: r.exists ? 'var(--success)' : 'var(--danger)',
                            color: r.exists ? 'var(--success)' : 'var(--danger)',
                          }}
                        >
                          {r.exists ? 'active' : 'missing'}
                        </span>
                      </div>
                      <div className="font-mono truncate" style={{ color: 'var(--muted)' }}>
                        {r.path}
                      </div>
                    </div>
                    {user.role === 'admin' && (
                      <button
                        type="button"
                        onClick={() => handleDeleteRoot(r.id)}
                        className="p-1.5 border cursor-pointer shrink-0"
                        style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                        title="Remove partition"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {user.role === 'admin' && (
                <form onSubmit={handleAddRoot} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    placeholder="Label (e.g. projects)"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="px-2.5 py-1.5 border text-xs outline-none"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  />
                  <input
                    type="text"
                    required
                    placeholder="/srv/projects"
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    className="px-2.5 py-1.5 border text-xs font-mono outline-none"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                  >
                    <Plus size={14} />
                    <span>Add Partition</span>
                  </button>
                </form>
              )}
            </div>
          )}

          {tab === 'agy-auth' && user.role === 'admin' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span style={{ color: 'var(--muted)' }}>Status:</span>
                  <span
                    className="px-2 py-0.5 border font-mono text-[11px] uppercase"
                    style={{
                      borderColor:
                        agyAuth?.state === 'completed'
                          ? 'var(--success)'
                          : agyAuth?.state === 'failed'
                            ? 'var(--danger)'
                            : agyAuth?.state === 'awaiting_auth'
                              ? 'var(--accent)'
                              : 'var(--border)',
                      color:
                        agyAuth?.state === 'completed'
                          ? 'var(--success)'
                          : agyAuth?.state === 'failed'
                            ? 'var(--danger)'
                            : agyAuth?.state === 'awaiting_auth'
                              ? 'var(--accent)'
                              : 'var(--muted)',
                    }}
                  >
                    {agyAuth?.state ?? 'idle'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {agyAuth?.state === 'awaiting_auth' ? (
                    <button
                      type="button"
                      onClick={handleCancelAgyAuth}
                      className="px-3 py-1.5 border text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      <Square size={12} />
                      <span>Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={agyLoading}
                      onClick={handleStartAgyAuth}
                      className="px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      <Play size={12} />
                      <span>Start AGY Login</span>
                    </button>
                  )}
                </div>
              </div>

              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                Runs <code className="font-mono">agy acp --login</code> on the VPS, extracts the Google OAuth link, and relays your localhost callback URL or authorization code back to the VPS.
              </p>

              {agyAuth?.authUrl && (
                <div
                  className="p-3 border space-y-2"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                >
                  <div className="text-[11px] font-mono uppercase" style={{ color: 'var(--muted)' }}>
                    OAuth Sign-In URL
                    {agyAuth.expectedPort ? ` (localhost port ${agyAuth.expectedPort})` : ''}
                  </div>
                  <div
                    className="p-2 border text-[11px] font-mono break-all select-all max-h-20 overflow-y-auto"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    {agyAuth.authUrl}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={agyAuth.authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      <ExternalLink size={13} />
                      <span>Open Google Login</span>
                    </a>
                    <button
                      type="button"
                      onClick={handleCopyAuthUrl}
                      className="px-3 py-1.5 border text-xs flex items-center gap-1.5 cursor-pointer"
                      style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      {copiedUrl ? <Check size={13} style={{ color: 'var(--success)' }} /> : <Copy size={13} />}
                      <span>{copiedUrl ? 'Copied' : 'Copy URL'}</span>
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmitCallback} className="space-y-2">
                <label className="block text-xs" style={{ color: 'var(--muted)' }}>
                  Complete Callback (paste <code className="font-mono">http://localhost:...</code> redirect URL or authorization code)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={callbackInput}
                    onChange={(e) => setCallbackInput(e.target.value)}
                    placeholder="http://localhost:8085/?code=... or auth code"
                    className="flex-1 px-2.5 py-1.5 border text-xs font-mono outline-none"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  />
                  <button
                    type="submit"
                    disabled={agyLoading || !callbackInput.trim()}
                    className="px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 shrink-0"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                  >
                    <Send size={13} />
                    <span>Submit</span>
                  </button>
                </div>
              </form>

              {agyAuth?.error && (
                <div className="p-2 border text-xs font-mono" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                  {agyAuth.error}
                </div>
              )}

              <div
                className="p-2.5 border font-mono text-[11px] max-h-48 overflow-y-auto space-y-0.5"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--muted)' }}
              >
                {agyAuth?.logs && agyAuth.logs.length > 0 ? (
                  agyAuth.logs.map((line, i) => (
                    <div key={i} className="break-all">
                      {line}
                    </div>
                  ))
                ) : (
                  <div>No output yet. Click Start AGY Login to begin.</div>
                )}
              </div>
            </div>
          )}

          {tab === 'password' && (
            <form onSubmit={handleChangePassword} className="space-y-3 max-w-sm">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-2.5 py-1.5 border text-xs font-mono outline-none"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                  New Password (min 8 chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-2.5 py-1.5 border text-xs font-mono outline-none"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                />
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium cursor-pointer"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Update Password
              </button>
            </form>
          )}

          {tab === 'audit' && (
            <div className="border divide-y font-mono text-[11px]" style={{ borderColor: 'var(--border)' }}>
              {auditLogs.map((log) => (
                <div key={log.id} className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1" style={{ borderColor: 'var(--border)' }}>
                  <div>
                    <span style={{ color: 'var(--accent)' }}>{log.action}</span>
                    {log.target && <span className="ml-2" style={{ color: 'var(--text)' }}>{log.target}</span>}
                  </div>
                  <div style={{ color: 'var(--muted)' }}>
                    {log.username || 'anon'} | {log.ip_address || '-'} | {new Date(log.created_at).toLocaleString()}
                  </div>
                </div>
              ))}
              {auditLogs.length === 0 && (
                <div className="p-3 text-xs" style={{ color: 'var(--muted)' }}>
                  No audit entries yet.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
