import { useEffect, useId, useState, type FormEvent } from 'react';
import { Check, UserRound, X, Eye, EyeOff, KeyRound, RefreshCw, ScrollText, Search, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import type { AuditLog, AuthUser } from '../lib/types';

export function PasswordDisclosure({ user }: { user: AuthUser }) {
  const panelId = useId();
  const lengthId = `${panelId}-length`;
  const [open, setOpen] = useState(false);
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

  function toggle() {
    if (busy) return;
    if (open) {
      clearPasswords();
      setError('');
      setSaved(false);
    }
    setOpen(!open);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setSaved(false);
    if (newPassword !== confirmation) { setError('The new passwords do not match.'); return; }
    setError('');
    setBusy(true);
    try {
      await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
      clearPasswords();
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the password.');
    } finally { setBusy(false); }
  }

  return <>
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><UserRound size={17} /><h3 id="profile-heading">Workspace account</h3></header>
      <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-expanded={open} aria-controls={panelId}
        title={open ? 'Cancel' : 'Change password'} aria-label={open ? 'Cancel password change' : 'Change password'} disabled={busy} onClick={toggle}>
        {open ? <X size={16} /> : <KeyRound size={16} />}
      </button>
    </div>
    <dl className="settings-profile"><div><dt>Signed in as</dt><dd>{user.username}</dd></div><div><dt>Role</dt><dd>{user.role === 'admin' ? 'Administrator' : 'Scoped user'}</dd></div></dl>
    <div id={panelId} hidden={!open}>
      {open && <form className="settings-form settings-password-form" onSubmit={save}>
        <input type="hidden" name="username" autoComplete="username" value={user.username} />
        <label>Current password<div className="password-input-wrap"><input name="current-password" type={showCurrent ? 'text' : 'password'} required autoComplete="current-password" disabled={busy} value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showCurrent ? 'Hide password' : 'Show password'} aria-pressed={showCurrent} disabled={busy} onClick={() => setShowCurrent(v => !v)}>{showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>
        <label>New password<div className="password-input-wrap"><input name="new-password" type={showNew ? 'text' : 'password'} required minLength={8} autoComplete="new-password" aria-describedby={lengthId} disabled={busy} value={newPassword} onChange={e => setNewPassword(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showNew ? 'Hide password' : 'Show password'} aria-pressed={showNew} disabled={busy} onClick={() => setShowNew(v => !v)}>{showNew ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>
        <p id={lengthId}>Use at least 8 characters.</p>
        <label>Confirm new password<div className="password-input-wrap"><input name="confirm-password" type={showConfirm ? 'text' : 'password'} required autoComplete="new-password" disabled={busy} value={confirmation} onChange={e => setConfirmation(e.target.value)} /><button type="button" className="password-toggle-btn" aria-label={showConfirm ? 'Hide password' : 'Show password'} aria-pressed={showConfirm} disabled={busy} onClick={() => setShowConfirm(v => !v)}>{showConfirm ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label>
        <p className="settings-note"><ShieldCheck size={15} /> Other workspace sessions will be signed out.</p>
        {error && <p className="chat-error" role="alert">{error}</p>}
        {saved && <p className="settings-positive" role="status">Password updated. Other workspace sessions were signed out.</p>}
        <div className="settings-actions password-actions">
          <button type="submit" className="ui-button work-primary settings-icon-btn" aria-label="Update password" title="Update password" disabled={busy}><Check size={16} /></button>
          <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Cancel" title="Cancel" disabled={busy} onClick={toggle}><X size={16} /></button>
        </div>
      </form>}
    </div>
  </>;
}

export function AuditSettings() {
  const [logs, setLogs] = useState<AuditLog[] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const request = new AbortController();
    api<{ logs: AuditLog[] }>('/api/auth/audit-logs', { cache: 'no-store', signal: request.signal })
      .then(({ logs: next }) => { if (!request.signal.aborted) setLogs(next); })
      .catch(err => { if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load audit logs.'); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [refresh]);
  const term = query.trim().toLowerCase();
  const matches = (logs ?? []).filter(log => [log.action, log.target, log.username ?? 'Anonymous', log.ip_address].some(value => value?.toLowerCase().includes(term)));

  return <section className="settings-card" aria-labelledby="audit-heading">
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><ScrollText size={17} /><h3 id="audit-heading">Audit log</h3></header>
      <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Refresh audit log" title="Refresh audit log" disabled={loading} onClick={() => { setLoading(true); setError(''); setRefresh(v => v + 1); }}><RefreshCw size={16} aria-hidden="true" /></button>
    </div>
    <p>Search the latest 100 recorded workspace events.</p>
    {logs !== null && logs.length > 0 && <label className="settings-search"><Search size={15} /><input type="search" aria-label="Search audit log" placeholder="Action, target, user, or IP" value={query} onChange={e => setQuery(e.target.value)} /></label>}
    {loading && <p role="status">{logs ? 'Refreshing events…' : 'Loading events…'}</p>}
    {error && <p className="chat-error" role="alert">{error}{logs !== null && ' Showing the last loaded events.'}</p>}
    {logs !== null && <>
      <p className="settings-audit-count" role="status">{logs.length === 0 ? 'No audit events recorded yet.' : matches.length === 0 ? 'No events match this search.' : `${matches.length} of ${logs.length} events`}</p>
      <ul className="settings-audit-list">{matches.map(log => <li key={log.id}>
        <code>{log.action}</code>
        {log.target && <div className="settings-audit-target">{log.target}</div>}
        <div className="settings-audit-meta"><span>{log.username || 'Anonymous'}</span>{log.ip_address && <span>{log.ip_address}</span>}<time dateTime={new Date(log.created_at).toISOString()}>{new Date(log.created_at).toLocaleString()}</time></div>
      </li>)}</ul>
    </>}
  </section>;
}
