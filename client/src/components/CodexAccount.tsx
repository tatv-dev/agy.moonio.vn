import { DefaultProfileButton, ProfileQuotaLine } from './ProfileControls';
import { useCodexQuota } from './useCodexQuota';
import { useEffect, useState } from 'react';
import { Bot, Check, Pencil, Plus, CheckCircle2, CircleOff, AlertTriangle, HelpCircle, Users, X, ExternalLink, Gauge, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';

export type CodexAccountState = { configured: boolean; connected: boolean; account?: { email: string; plan: string | null }; pending?: boolean; device?: { url: string; code: string; expiresAt: number } };

type Profile = { id: string; name: string; isDefault: boolean; connected: boolean; userIds?: string[] };
type Profiles = { canManage: boolean; profiles: Profile[] };
type Directory = { codexOwner: string | null; users: { id: string; username: string; isActive: boolean }[] };
const profileUrl = '/api/codex/profiles';
const iconButton = 'ui-button settings-secondary settings-icon-btn';
function notify() { window.dispatchEvent(new Event('codex-profiles-changed')); }

export function CodexAccount({ onChange }: { onChange: (state: CodexAccountState) => void }) {
  const [data, setData] = useState<Profiles>();
  const [directory, setDirectory] = useState<Directory>();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [refreshAll, setRefreshAll] = useState(0);
  const [accounts, setAccounts] = useState<Record<string, CodexAccountState>>({});

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' } as const;
    async function load() {
      setError('');
      try {
        const result = await api<Profiles>(profileUrl, options);
        if (controller.signal.aborted) return;
        setData(result);
        if (result.canManage) {
          const users = await api<Directory>('/api/admin/users', options);
          if (!controller.signal.aborted) setDirectory(users);
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load Codex settings.');
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    if (!data) return;
    const connected = data.profiles.find(p => accounts[p.id]?.connected ?? p.connected);
    const primary = connected ?? data.profiles.find(p => p.isDefault) ?? data.profiles[0];
    onChange({ ...(accounts[primary?.id] ?? { configured: true }), connected: !!connected });
  }, [accounts, data, onChange]);

  async function save(change: { name: string } | { isDefault: true } | { userIds: string[] }, id?: string) {
    if (!data?.canManage) return false;
    setSaving(true); setError('');
    try {
      const url = id ? `${profileUrl}/${encodeURIComponent(id)}` : profileUrl;
      await api(url, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(change) });
      if (!id) setName('');
      notify(); setRevision(v => v + 1);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile.');
      return false;
    } finally { setSaving(false); }
  }

  return <section className="settings-card" aria-labelledby="codex-account-heading">
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><Bot size={17} /><h3 id="codex-account-heading">ChatGPT · Codex</h3></header>
      {data?.canManage && <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label="Refresh all ChatGPT profiles" disabled={saving}
        onClick={() => setRefreshAll(v => v + 1)} title="Refresh sign-in status and quota for all profiles">
        <RefreshCw size={15} aria-hidden="true" />
      </button>}
    </div>
    {error && <div className="settings-actions"><p className="chat-error" role="alert">{error}</p>
      <button type="button" className={iconButton} title="Reload profiles" aria-label="Reload profiles" onClick={() => setRevision(v => v + 1)}><RefreshCw size={15} /></button></div>}
    {!data && !error && <p role="status">Loading profiles…</p>}
    {data?.profiles.length === 0 && <p>No ChatGPT profiles available.</p>}
    <ul className="settings-audit-list agy-profiles-list">
      {data?.profiles.map(profile => !data.canManage ? <li key={profile.id}>{profile.name} · {profile.connected ? 'Connected' : 'Not connected'}</li> : <ProfileCard refreshAll={refreshAll} key={profile.id} profile={profile} canManage={data.canManage}
      directory={directory} saving={saving} patch={change => save(change, profile.id)}
      onChange={next => {
        if (accounts[profile.id]?.connected && !next.connected) setRevision(v => v + 1);
        setAccounts(prev => ({ ...prev, [profile.id]: next }));
      }} />)}
    </ul>
    {data?.canManage && <form className="agy-profile-add" onSubmit={e => { e.preventDefault(); if (name.trim() && !saving) void save({ name: name.trim() }); }}>
      <input aria-label="New profile name" maxLength={64} value={name} disabled={saving} onChange={e => setName(e.target.value)} placeholder="Profile name" required />
      <button className="ui-button settings-secondary settings-compact-btn" title="Add profile" aria-label="Add profile" disabled={saving || !name.trim()}>
        <Plus size={14} aria-hidden="true" />
        <span>Add</span>
      </button>
    </form>}
  </section>;
}

function ProfileCard({ refreshAll, profile, canManage, directory, saving, patch, onChange }: {
  refreshAll: number; profile: Profile; canManage: boolean; directory?: Directory; saving: boolean;
  patch: (change: { name: string } | { isDefault: true } | { userIds: string[] }) => Promise<boolean>;
  onChange: (state: CodexAccountState) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [access, setAccess] = useState<string[]>();
  const query = `?profileId=${encodeURIComponent(profile.id)}`;
  const users = directory?.users.filter(u => u.username !== directory.codexOwner && (u.isActive || profile.userIds?.includes(u.id)));
  const [state, setState] = useState<CodexAccountState>();
  const { quota, quotaLoading, quotaError, fetchQuota } = useCodexQuota(!!state?.connected, profile.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function update(next: CodexAccountState) {
    if (!next.connected) setAccess(undefined);
    if (next.connected !== (state?.connected ?? profile.connected)) notify();
    setError(''); setState(next); onChange(next);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try { const next = await api<CodexAccountState>(`/api/codex/account${query}`, { cache: 'no-store', signal: controller.signal }); if (!controller.signal.aborted) update(next); }
      catch (err) { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not read Codex account.'); }
    }
    if (!busy && (state === undefined || state.pending)) {
      void read();
      const timer = state?.pending ? setInterval(() => void read(), 3500) : undefined;
      return () => { controller.abort(); clearInterval(timer); };
    }
    return () => controller.abort();
  }, [busy, state?.pending, state === undefined]);

  async function act(kind: 'login' | 'cancel' | 'logout' | 'refresh') {
    setBusy(true); setError('');
    try {
      if (kind === 'login') update(await api<CodexAccountState>(`/api/codex/login${query}`, { method: 'POST' }));
      else {
        if (kind !== 'refresh') await api(kind === 'logout' ? `/api/codex/account${query}` : `/api/codex/login${query}`, { method: 'DELETE' });
        update(await api<CodexAccountState>(`/api/codex/account${query}`, { cache: 'no-store' }));
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Codex account request failed.'); }
    finally { setBusy(false); }
  }

  async function checkProfile() {
    await Promise.all([act('refresh'), state?.connected && fetchQuota(true)]);
  }
  useEffect(() => {
    if (refreshAll && !busy && !state?.pending) void checkProfile();
  }, [refreshAll]);

  const status = error ? 'Account check failed' : state?.connected ? 'Signed in' : state?.pending ? 'Signing in' : state ? 'Not signed in' : 'Checking account';
  const Icon = error ? AlertTriangle : state?.connected ? CheckCircle2 : !state || state.pending ? HelpCircle : CircleOff;
  const tone = error ? 'is-error' : state?.connected ? 'is-signed-in' : !state || state.pending ? 'is-unknown' : 'is-signed-out';
  const plan = state?.account?.plan || quota?.planType;
  return <li className="agy-profile-item" aria-label={profile.name}>
    <div className="settings-card-toolbar">
      <div className="agy-profile-title">
        <span title={status}><Icon size={15} className={'agy-profile-icon ' + tone} aria-label={status} /></span>
        <strong>{profile.name}</strong>
        {profile.isDefault && <span className="settings-status agy-profile-badge" data-tone="positive">Active default</span>}
      </div>
      <div className="agy-profile-actions">
        <DefaultProfileButton active={profile.isDefault} busy={saving || busy} name={profile.name} onSelect={() => void patch({ isDefault: true })} />
        {state?.connected ? (
          <button type="button" className="ui-button settings-danger" title="Disconnect ChatGPT" aria-label="Disconnect ChatGPT" disabled={busy} onClick={() => void act('logout')}><LogOut size={15} /></button>
        ) : (
          <button type="button" className={iconButton} title="Connect ChatGPT" aria-label="Connect ChatGPT" disabled={busy || !state?.configured || state.pending} onClick={() => void act('login')}><LogIn size={15} /></button>
        )}
        <button type="button" className={iconButton} title="Check sign-in and quota" aria-label="Check sign-in and quota" disabled={busy || quotaLoading} onClick={() => void checkProfile()}><Gauge size={15} /></button>
        <button type="button" className={iconButton} title="Rename profile" aria-label="Rename profile" disabled={saving} onClick={() => setDraft(profile.name)}><Pencil size={15} /></button>
        <button type="button" className={iconButton} title="Manage trusted users" aria-label="Manage trusted users" aria-expanded={!!access} disabled={saving || !directory || !state?.connected} onClick={() => setAccess(access ? undefined : profile.userIds ?? [])}><Users size={15} /></button>
      </div>
    </div>
    {canManage && draft !== undefined && <form className="settings-access-bar" onSubmit={async e => {
      e.preventDefault(); if (!saving && draft.trim() && await patch({ name: draft.trim() })) setDraft(undefined);
    }}>
      <label className="settings-access-field settings-form">Profile name<input required maxLength={64} value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /></label>
      <button className={`${iconButton} settings-save`} title="Save name" aria-label="Save name" disabled={saving || !draft.trim()}><Check size={15} /></button>
      <button type="button" className={iconButton} title="Cancel rename" aria-label="Cancel rename" onClick={() => setDraft(undefined)}><X size={15} /></button>
    </form>}
    {canManage && access && users && <fieldset className="settings-inline-confirm" disabled={saving}>
      <legend>Trusted users</legend>
      <p>Only grant access to people you trust. Codex can read and change workspace files and use this account’s quota.</p>
      {!users.length && <p>No other users available.</p>}
      {users.map(u => <label key={u.id} className="settings-toggle">
        <input type="checkbox" checked={access.includes(u.id)}
          onChange={e => setAccess(e.target.checked ? [...access, u.id] : access.filter(id => id !== u.id))} />
        {u.username}{!u.isActive && ' (inactive)'}
      </label>)}
      <div className="settings-actions">
        <button type="button" className={`${iconButton} settings-save`} title="Save access" aria-label="Save access" onClick={async () => { if (await patch({ userIds: access })) setAccess(undefined); }}><Check size={15} /></button>
        <button type="button" className={iconButton} title="Cancel access changes" aria-label="Cancel access changes" onClick={() => setAccess(undefined)}><X size={15} /></button>
      </div>
    </fieldset>}
    {error && <p className="chat-error" role="alert">{error}</p>}
    {!state && !error && <p role="status">Checking account…</p>}
    {state?.configured === false && <p>Codex is disabled. Configure CODEX_BIN and CODEX_OWNER on the server.</p>}
    {!!state?.connected && <>
      <small className="codex-profile-meta">{state.account?.email}{plan && <strong>{plan}</strong>}</small>
      {quotaError && <p className="chat-error" role="alert">{quotaError}</p>}
      {quotaLoading && !quota && <p role="status">Loading quota…</p>}
      {quota && (
        <div className="agy-profile-quota-list">
          {quota.buckets.flatMap(bucket => bucket.windows.map((window, idx) => (
            <ProfileQuotaLine key={bucket.id + ':' + idx} name={/^codex$/i.test(bucket.name) ? 'Codex' : bucket.name}
              label={window.label} percent={window.remainingPercent} remaining={window.remainingPercent + '%'} resetsAt={window.resetsAt} />
          )))}
          {quota.credits && (
            <div className="agy-profile-quota-line">
              <span>Credits</span>
              <span className="settings-status" data-tone="positive">
                {quota.credits.unlimited ? 'Unlimited' : quota.credits.balance ?? (quota.credits.hasCredits ? 'Available' : 'None')}
              </span>
            </div>
          )}
          <small className="agy-profile-quota-time">Updated {new Date(quota.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>
        </div>
      )}
    </>}
    {state?.configured && !state.connected && !state.pending && <p>Not connected</p>}
    {canManage && state?.pending && <div className="space-y-2"><p role="status">Waiting for OpenAI sign-in…</p>{state.device && <>
      <p>Enter this one-time code on the verification page. Don’t share it.</p>
      <code className="block select-all text-lg tracking-wider">{state.device.code}</code>
      <a className="ui-button" target="_blank" rel="noopener noreferrer" href={state.device.url}><ExternalLink size={15} /> Open verification page</a>
    </>}
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act('cancel')}>Cancel</button>
    </div>}
    {error && <button type="button" className="ui-button" disabled={busy} onClick={() => void act('refresh')}><RefreshCw size={15} /> Check again</button>}
  </li>;
}
