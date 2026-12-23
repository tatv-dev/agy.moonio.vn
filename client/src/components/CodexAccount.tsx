import { useCodexQuota } from './useCodexQuota';
import { useEffect, useState } from 'react';
import { Bot, Check, Pencil, Plus, Star, Users, X, ExternalLink, Gauge, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';

const resetFormatter = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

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
    <header className="settings-card-heading"><Bot size={17} /><h3 id="codex-account-heading">ChatGPT · Codex</h3></header>
    {error && <div className="settings-actions"><p className="chat-error" role="alert">{error}</p>
      <button type="button" className={iconButton} title="Reload profiles" aria-label="Reload profiles" onClick={() => setRevision(v => v + 1)}><RefreshCw size={15} /></button></div>}
    {!data && !error && <p role="status">Loading profiles…</p>}
    {data?.canManage && <form className="settings-access-bar" onSubmit={e => { e.preventDefault(); if (name.trim() && !saving) void save({ name: name.trim() }); }}>
      <label className="settings-access-field settings-form">New profile
        <input maxLength={64} value={name} disabled={saving} onChange={e => setName(e.target.value)} placeholder="Profile name" required />
      </label>
      <button className={iconButton} title="Add profile" aria-label="Add profile" disabled={saving || !name.trim()}><Plus size={16} /></button>
    </form>}
    {data?.profiles.length === 0 && <p>No ChatGPT profiles available.</p>}
    {data?.profiles.map(profile => !data.canManage ? <p key={profile.id}>{profile.name} · {profile.connected ? 'Connected' : 'Not connected'}</p> : <ProfileCard key={profile.id} profile={profile} canManage={data.canManage}
      directory={directory} saving={saving} patch={change => save(change, profile.id)}
      onChange={next => {
        if (accounts[profile.id]?.connected && !next.connected) setRevision(v => v + 1);
        setAccounts(prev => ({ ...prev, [profile.id]: next }));
      }} />)}
  </section>;
}

function ProfileCard({ profile, canManage, directory, saving, patch, onChange }: {
  profile: Profile; canManage: boolean; directory?: Directory; saving: boolean;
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

  return <section className="settings-divider" aria-label={profile.name}>
    <div className="settings-card-toolbar">
      <div className="settings-actions"><strong className="break-all">{profile.name}</strong>
        {profile.isDefault && <span className="settings-status">Default</span>}
      </div>
      <div className="settings-actions">
        {canManage && <>
          {!profile.isDefault && <button type="button" className={iconButton} title="Make default" aria-label="Make default" disabled={saving} onClick={() => void patch({ isDefault: true })}><Star size={15} /></button>}
          <button type="button" className={iconButton} title="Rename profile" aria-label="Rename profile" disabled={saving} onClick={() => setDraft(profile.name)}><Pencil size={15} /></button>
          <button type="button" className={iconButton} title="Manage trusted users" aria-label="Manage trusted users" aria-expanded={!!access} disabled={saving || !directory || !state?.connected} onClick={() => setAccess(access ? undefined : profile.userIds ?? [])}><Users size={15} /></button>
        </>}
        <button type="button" className={iconButton} title="Refresh account" aria-label="Refresh account" disabled={busy} onClick={() => void act('refresh')}><RefreshCw size={15} /></button>
        {state?.connected && <button type="button" className={iconButton} title="Refresh quota" aria-label="Refresh quota" disabled={busy || quotaLoading} onClick={() => void fetchQuota(true)}><Gauge size={15} /></button>}
      </div>
    </div>
    {canManage && draft !== undefined && <form className="settings-access-bar" onSubmit={async e => {
      e.preventDefault(); if (!saving && draft.trim() && await patch({ name: draft.trim() })) setDraft(undefined);
    }}>
      <label className="settings-access-field settings-form">Profile name<input required maxLength={64} value={draft} disabled={saving} onChange={e => setDraft(e.target.value)} /></label>
      <button className={iconButton} title="Save name" aria-label="Save name" disabled={saving || !draft.trim()}><Check size={15} /></button>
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
        <button type="button" className={iconButton} title="Save access" aria-label="Save access" onClick={async () => { if (await patch({ userIds: access })) setAccess(undefined); }}><Check size={15} /></button>
        <button type="button" className={iconButton} title="Cancel access changes" aria-label="Cancel access changes" onClick={() => setAccess(undefined)}><X size={15} /></button>
      </div>
    </fieldset>}
    {error && <p className="chat-error" role="alert">{error}</p>}
    {!state && !error && <p role="status">Checking account…</p>}
    {state?.configured === false && <p>Codex is disabled. Configure CODEX_BIN and CODEX_OWNER on the server.</p>}
    {!!state?.connected && <>
      <p className="settings-status" data-tone="positive">Connected</p>
      <dl className="settings-profile">
        <div><dt>Account</dt><dd>{state.account?.email || 'Not reported by Codex'}</dd></div>
        {(state.account?.plan || quota?.planType) && <div><dt>Plan</dt><dd>{state.account?.plan || quota?.planType}</dd></div>}
      </dl>
      {quotaError && <p className="chat-error" role="alert">{quotaError}</p>}
      {quotaLoading && !quota && <p role="status">Loading quota…</p>}
      {quota && (
        <div className="codex-quota-list">
          {quota.buckets.map(bucket => (
            <div key={bucket.id} className="codex-quota-row">
              <strong>{bucket.name}</strong>
              <div className="settings-actions">
                {bucket.windows.map((w, idx) => (
                  <span
                    key={`${w.label}-${idx}`}
                    className="settings-status"
                    data-tone={w.remainingPercent > 20 ? 'positive' : w.remainingPercent > 0 ? 'warning' : 'danger'}
                    title={w.resetsAt ? `Resets at ${new Date(w.resetsAt).toLocaleString()}` : undefined}
                  >
                    {w.label}: {w.remainingPercent}% left
                    {w.resetsAt && <><br />Resets <time dateTime={w.resetsAt}>{resetFormatter.format(new Date(w.resetsAt))}</time></>}
                  </span>
                ))}
              </div>
            </div>
          ))}
          {quota.credits && (
            <div className="codex-quota-row">
              <span>Credits</span>
              <span className="settings-status" data-tone="positive">
                {quota.credits.unlimited ? 'Unlimited' : quota.credits.balance ?? (quota.credits.hasCredits ? 'Available' : 'None')}
              </span>
            </div>
          )}
          <small className="agy-profile-quota-time">Updated {new Date(quota.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>
        </div>
      )}
      {canManage && <div className="settings-actions">
        <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => void act('logout')}><LogOut size={15} /> Disconnect ChatGPT</button>
      </div>}
    </>}
    {state?.configured && !state.connected && !state.pending && <p>Not connected</p>}
    {canManage && state?.configured && !state.connected && !state.pending && <div className="settings-actions"><button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => void act('login')}><LogIn size={15} /> Connect ChatGPT</button></div>}
    {canManage && state?.pending && <div className="space-y-2"><p role="status">Waiting for OpenAI sign-in…</p>{state.device && <>
      <p>Enter this one-time code on the verification page. Don’t share it.</p>
      <code className="block select-all text-lg tracking-wider">{state.device.code}</code>
      <a className="ui-button" target="_blank" rel="noopener noreferrer" href={state.device.url}><ExternalLink size={15} /> Open verification page</a>
    </>}
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act('cancel')}>Cancel</button>
    </div>}
    {error && <button type="button" className="ui-button" disabled={busy} onClick={() => void act('refresh')}><RefreshCw size={15} /> Check again</button>}
  </section>;
}
