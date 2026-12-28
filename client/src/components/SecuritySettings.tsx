import { useEffect, useId, useState, type FormEvent } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, X, Eye, EyeOff, KeyRound, RefreshCw, ScrollText, Search, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import type { AuditLog, AuditLogPage, AuthUser } from '../lib/types';
import './AuditSettings.css';

export function PasswordDisclosure({ user }: { user: AuthUser }) {
  const [open, setOpen] = useState(false);
  return <section className="settings-card">
    <div className="settings-card-toolbar">
      <strong>{user.username}</strong>
      <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-expanded={open}
        aria-label="Change password" title="Change password" onClick={() => setOpen(!open)}><KeyRound size={15} /></button>
    </div>
    {open && <PasswordForm user={user} onCancel={() => setOpen(false)} />}
  </section>;
}

export function PasswordForm({ user, reset = false, onCancel }: {
  user: Pick<AuthUser, 'id' | 'username'>; reset?: boolean; onCancel: () => void;
}) {
  const panelId = useId();
  const lengthId = `${panelId}-length`;
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  function clearPasswords() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmation('');
    setShowCurrent(false); setShowNew(false); setShowConfirm(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setSaved(false);
    if (!reset && newPassword !== confirmation) { setError('The new passwords do not match.'); return; }
    setError('');
    setBusy(true);
    try {
      if (reset) {
        await api('/api/admin/users/' + encodeURIComponent(user.id), { method: 'PUT', body: JSON.stringify({ password: newPassword }) });
      } else await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
      clearPasswords();
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the password.');
    } finally { setBusy(false); }
  }

  return <form className="settings-form settings-password-form" onSubmit={save}>
        <input type="hidden" name="username" autoComplete="username" value={user.username} />
        {!reset && <label>Current password<div className="password-input-wrap"><input name="current-password" type={showCurrent ? 'text' : 'password'} required autoComplete="current-password" disabled={busy} value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showCurrent ? 'Hide password' : 'Show password'} aria-pressed={showCurrent} disabled={busy} onClick={() => setShowCurrent(v => !v)}>{showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>}
        <label>New password<div className="password-input-wrap"><input name="new-password" type={showNew ? 'text' : 'password'} required minLength={8} autoComplete="new-password" aria-describedby={lengthId} disabled={busy} value={newPassword} onChange={e => setNewPassword(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showNew ? 'Hide password' : 'Show password'} aria-pressed={showNew} disabled={busy} onClick={() => setShowNew(v => !v)}>{showNew ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>
        <p id={lengthId}>Use at least 8 characters.</p>
        {!reset && <label>Confirm new password<div className="password-input-wrap"><input name="confirm-password" type={showConfirm ? 'text' : 'password'} required autoComplete="new-password" disabled={busy} value={confirmation} onChange={e => setConfirmation(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showConfirm ? 'Hide password' : 'Show password'} aria-pressed={showConfirm} disabled={busy} onClick={() => setShowConfirm(v => !v)}>{showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>}
        <p className="settings-note"><ShieldCheck size={15} /> Other workspace sessions will be signed out.</p>
        {error && <p className="chat-error" role="alert">{error}</p>}
        {saved && <p className="settings-positive" role="status">Password updated. Other workspace sessions were signed out.</p>}
        <div className="settings-actions password-actions">
          <button type="submit" className="ui-button settings-save settings-icon-btn" aria-label="Update password" title="Update password" disabled={busy}><Check size={16} /></button>
          <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Cancel" title="Cancel" disabled={busy} onClick={onCancel}><X size={16} /></button>
        </div>
  </form>;
}

function AuditEvent({ log }: { log: AuditLog }) {
  const date = new Date(log.created_at);
  return <li><details>
    <summary>
      <ChevronRight size={15} aria-hidden="true" />
      <span className="audit-event">
        <span className="audit-title">
          <code>{log.action}</code>
          {log.status_code != null && <b className={log.status_code >= 400 ? 'audit-failure' : ''}>{log.status_code}</b>}
          <span>{log.target}</span>
        </span>
        <span className="settings-audit-meta">
          <span>{log.username || 'Anonymous'}</span><span>{log.ip_address}</span>
          <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
        </span>
      </span>
    </summary>
    <dl>
      <dt>Target</dt><dd>{log.target || '—'}</dd>
      <dt>Request</dt><dd><code>{[log.method, log.route].filter(Boolean).join(' ') || '—'}</code></dd>
      <dt>Status</dt><dd>{log.status_code ?? '—'}</dd>
      <dt>Duration</dt><dd>{log.duration_ms == null ? '—' : `${log.duration_ms} ms`}</dd>
      <dt>User ID</dt><dd>{log.user_id || '—'}</dd>
      <dt>Event ID</dt><dd>{log.id}</dd>
    </dl>
  </details></li>;
}

const initialFilters = { q: '', action: '', from: '', to: '', page: 1, pageSize: 25 };

export function AuditSettings() {
  const [result, setResult] = useState<AuditLogPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(initialFilters);
  const { q, action, from, to, page, pageSize } = filters;
  const invalidRange = Boolean(from && to && from > to);
  const filtered = Boolean(query || action || from || to);
  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / pageSize));

  function changeFilter(change: Partial<typeof initialFilters>) {
    setFilters(prev => ({ ...prev, ...change, page: 1 }));
  }

  useEffect(() => {
    if (query.trim() === q) return;
    const timer = window.setTimeout(() => changeFilter({ q: query.trim() }), 300);
    return () => window.clearTimeout(timer);
  }, [query, q]);

  useEffect(() => {
    if (invalidRange) return;
    const request = new AbortController();
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (q) params.set('q', q);
    if (action) params.set('action', action);
    // Interpret calendar dates in the viewer's local time, including the entire last day.
    if (from) params.set('from', String(new Date(`${from}T00:00:00`).getTime()));
    if (to) params.set('to', String(new Date(`${to}T23:59:59.999`).getTime()));
    setLoading(true);
    setError('');
    api<AuditLogPage>(`/api/auth/audit-logs?${params}`, { cache: 'no-store', signal: request.signal })
      .then(next => {
        if (request.signal.aborted) return;
        const last = Math.max(1, Math.ceil(next.total / pageSize));
        if (page > last) setFilters(prev => ({ ...prev, page: last }));
        else setResult(next);
      })
      .catch(err => { if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load audit logs.'); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [q, action, from, to, page, pageSize, refresh, invalidRange]);

  return <section className="settings-card audit-panel" aria-labelledby="audit-heading">
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><ScrollText size={17} /><h3 id="audit-heading">Audit log</h3></header>
      <div className="settings-actions">
        {filtered && <button type="button" className="ui-button settings-secondary" onClick={() => {
          setQuery(''); setFilters({ ...initialFilters, pageSize });
        }}>Clear filters</button>}
        <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Refresh audit log" title="Refresh audit log" disabled={loading || invalidRange} onClick={() => setRefresh(v => v + 1)}><RefreshCw size={16} aria-hidden="true" /></button>
      </div>
    </div>
    <div className="audit-filters">
      <label className="settings-search"><Search size={15} /><input type="search" aria-label="Search audit log" placeholder="Action, target, user, or IP" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <div className="audit-select">
        <select aria-label="Filter by action" value={action} onChange={e => changeFilter({ action: e.target.value })}>
          <option value="">All actions</option>
          {result?.actions.map(name => <option key={name} value={name}>{name}</option>)}
        </select><ChevronDown size={15} aria-hidden="true" />
      </div>
      <label>From<input type="date" max={to || undefined} value={from} onChange={e => changeFilter({ from: e.target.value })} /></label>
      <label>To<input type="date" min={from || undefined} value={to} onChange={e => changeFilter({ to: e.target.value })} /></label>
    </div>
    {invalidRange ? <p role="alert" className="chat-error">The end date must not precede the start date.</p>
      : error ? <p role="alert" className="chat-error">{error}</p>
      : loading ? <p role="status">Loading events…</p>
      : result && <>
        <div className="audit-pages">
          <p className="settings-audit-count" role="status">{result.total ? `${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + result.logs.length} of ${result.total} events` : filtered ? 'No events match these filters.' : 'No audit events recorded yet.'}</p>
          <div className="audit-select">
            <select aria-label="Events per page" value={pageSize} onChange={e => changeFilter({ pageSize: Number(e.target.value) })}>
              {[25, 50, 100].map(size => <option key={size} value={size}>{size} / page</option>)}
            </select><ChevronDown size={15} aria-hidden="true" />
          </div>
          <nav aria-label="Audit pages">
            <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Previous page" disabled={page <= 1} onClick={() => setFilters({ ...filters, page: page - 1 })}><ChevronLeft size={15} /></button>
            {page} / {pages}
            <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Next page" disabled={page >= pages} onClick={() => setFilters({ ...filters, page: page + 1 })}><ChevronRight size={15} /></button>
          </nav>
        </div>
        {result.logs.length > 0 && <ul className="settings-audit-list">{result.logs.map(log => <AuditEvent key={log.id} log={log} />)}</ul>}
      </>}
  </section>;
}
