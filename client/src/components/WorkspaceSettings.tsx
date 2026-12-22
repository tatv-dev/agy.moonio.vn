import { useEffect, useState, type FormEvent } from 'react';
import { Check, ExternalLink, FolderLock, Gauge, LogIn, Plus, ScrollText, Server, Sparkles, Terminal, Trash2, UserRound, Users } from 'lucide-react';
import { api } from '../lib/api';
import { CodexAccount, type CodexAccountState } from './CodexAccount';
import { AuditSettings, PasswordDisclosure } from './SecuritySettings';
import { ServerSettings } from './ServerSettings';
import { SkillsSettings } from './SkillsSettings';
import { UsersSettings } from './UsersSettings';
import type { AllowedRoot, AuthUser, Project } from '../lib/types';

const sections = [
  { id: 'accounts', label: 'Accounts', description: 'Your workspace profile and the provider accounts used by this server.', icon: UserRound, admin: false },
  { id: 'users', label: 'Users', description: 'Create accounts and control which project folders each user can access.', icon: Users, admin: true },
  { id: 'skills', label: 'Skills', description: 'Reusable instructions you can call in chat with / or @.', icon: Sparkles, admin: false },
  { id: 'server', label: 'Server', description: 'Check provider readiness and manage temporary server caches.', icon: Server, admin: true },
  { id: 'partitions', label: 'Folders', description: 'Server folders available for project operations.', icon: FolderLock, admin: true },
  { id: 'audit', label: 'Audit', description: 'Review activity recorded by AGY Control.', icon: ScrollText, admin: true },
] as const;
export type SettingsTab = typeof sections[number]['id'];

type AgyAuthStatus = {
  state: 'idle' | 'awaiting_auth' | 'completed' | 'failed';
  profileId?: string;
  authUrl: string | null;
  error: string | null;
};

type AgyProfile = {
  id: string;
  name: string;
  isSystem: boolean;
  isActive: boolean;
  createdAt: number;
};

function AgyAccount() {
  const [status, setStatus] = useState<AgyAuthStatus>();
  const [profiles, setProfiles] = useState<AgyProfile[]>([]);
  const [newProfileName, setNewProfileName] = useState('');
  const [quotaByProfile, setQuotaByProfile] = useState<Record<string, string>>({});
  const [quotaChecking, setQuotaChecking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [callback, setCallback] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = status?.state === 'awaiting_auth';

  async function refreshProfiles() {
    try {
      const data = await api<{ profiles: AgyProfile[] }>('/api/agy/profiles', { cache: 'no-store' });
      setProfiles(data.profiles);
    } catch { /* Non-fatal if profiles endpoint fails transiently */ }
  }

  useEffect(() => { void refreshProfiles(); }, []);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const next = await api<AgyAuthStatus>('/api/agy/auth/status', { cache: 'no-store', signal: controller.signal });
        if (!controller.signal.aborted) setStatus(next);
      } catch {
        if (!controller.signal.aborted) setError(current => current || 'Could not read the AGY sign-in status.');
      }
    }
    void refresh();
    const timer = pending ? setInterval(() => void refresh(), 3000) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [pending, busy]);

  async function act(kind: 'start' | 'cancel' | 'callback', profileId?: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (kind === 'callback') {
        await api('/api/agy/auth/callback', { method: 'POST', body: JSON.stringify({ input: callback.trim() }) });
        setCallback(''); setNotice('Sign-in response sent. Waiting for AGY to finish.');
        setStatus(await api<AgyAuthStatus>('/api/agy/auth/status', { cache: 'no-store' }));
      } else if (kind === 'start') {
        setCallback('');
        setStatus(await api<AgyAuthStatus>('/api/agy/auth/start', {
          method: 'POST',
          body: JSON.stringify(profileId ? { profileId } : {}),
        }));
      } else {
        setCallback('');
        setStatus(await api<AgyAuthStatus>('/api/agy/auth/cancel', { method: 'POST' }));
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'AGY sign-in request failed.'); }
    finally { setBusy(false); }
  }

  async function createProfile(e: FormEvent) {
    e.preventDefault();
    const name = newProfileName.trim();
    if (!name || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ profiles: AgyProfile[] }>('/api/agy/profiles', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      setProfiles(res.profiles);
      setNewProfileName('');
      setNotice(`Created sandbox profile "${name}". Click Sign in next to it to link a Google account.`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create profile.'); }
    finally { setBusy(false); }
  }

  async function activateProfile(id: string, name: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ profiles: AgyProfile[] }>(`/api/agy/profiles/${encodeURIComponent(id)}/activate`, { method: 'POST' });
      setProfiles(res.profiles);
      setNotice(`Active default AGY profile switched to "${name}". New sessions will use it.`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not switch profile.'); }
    finally { setBusy(false); }
  }

  async function removeProfile(id: string, name: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ profiles: AgyProfile[] }>(`/api/agy/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setProfiles(res.profiles);
      setNotice(`Removed profile "${name}".`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete profile.'); }
    finally { setBusy(false); }
  }

  async function checkProfileQuota(id: string) {
    if (quotaChecking) return;
    setQuotaChecking(id); setError('');
    try {
      const res = await api<{ text: string }>(`/api/system/agy-usage?profileId=${encodeURIComponent(id)}`, { cache: 'no-store' });
      const firstLine = res.text.split(/\r?\n/).find(l => l.trim()) ?? 'Signed in';
      setQuotaByProfile(prev => ({ ...prev, [id]: firstLine.slice(0, 120) }));
    } catch {
      setQuotaByProfile(prev => ({ ...prev, [id]: 'Not signed in or quota unavailable' }));
    } finally { setQuotaChecking(null); }
  }

  const signingProfileName = profiles.find(p => p.id === status?.profileId)?.name ?? status?.profileId ?? 'Default';
  const label = !status ? (error ? 'Status unavailable' : 'Checking sign-in…') : {
    idle: 'No active sign-in request',
    awaiting_auth: `Waiting for Google sign-in (${signingProfileName})`,
    completed: `Sign-in completed (${signingProfileName})`,
    failed: `Sign-in failed (${signingProfileName})`,
  }[status.state];

  return <section className="settings-card" aria-labelledby="agy-account-heading">
    <header className="settings-card-heading"><Terminal size={17} /><h3 id="agy-account-heading">Google · Antigravity</h3></header>
    <p>Each profile runs in its own isolated <code>HOME</code> sandbox, allowing multiple Google accounts to run independently.</p>
    <p className="settings-status" role="status">{label}</p>
    {error && <p className="chat-error" role="alert">{error}</p>}
    {status?.state === 'failed' && status.error && <p className="chat-error" role="alert">{status.error}</p>}
    {notice && <p className="settings-positive" role="status">{notice}</p>}

    {pending && <>
      <div className="settings-actions">
        {status.authUrl && <a href={status.authUrl} target="_blank" rel="noopener noreferrer" className="ui-button work-primary"><ExternalLink size={14} /> Open Google sign-in</a>}
        <button type="button" disabled={busy} className="ui-button settings-secondary" onClick={() => void act('cancel')}>Cancel sign-in</button>
      </div>
      {status.authUrl && <form className="settings-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (callback.trim()) void act('callback'); }}>
        <label>Redirect URL or authorization code ({signingProfileName})<input type="password" autoComplete="off" value={callback} onChange={e => setCallback(e.target.value)} disabled={busy} required /></label>
        <button className="ui-button settings-secondary" disabled={busy || !callback.trim()}>Complete sign-in</button>
      </form>}
    </>}

    <ul className="settings-audit-list agy-profiles-list">
      {profiles.map(p => (
        <li key={p.id} className="agy-profile-item">
          <div className="settings-card-toolbar">
            <div>
              <strong>{p.name}</strong>
              {p.isActive && <span className="settings-status agy-profile-badge" data-tone="positive">Active default</span>}
            </div>
            <div className="agy-profile-actions">
              {!p.isActive && (
                <button type="button" className="ui-button settings-secondary" disabled={busy} title="Set as default active profile" onClick={() => void activateProfile(p.id, p.name)}>
                  <Check size={13} /> Use
                </button>
              )}
              <button type="button" className="ui-button settings-secondary" disabled={busy || pending} title={`Sign in Google account for ${p.name}`} onClick={() => void act('start', p.id)}>
                <LogIn size={13} /> Sign in
              </button>
              <button type="button" className="ui-button settings-secondary" disabled={quotaChecking === p.id} title="Check sign-in & quota" onClick={() => void checkProfileQuota(p.id)}>
                <Gauge size={13} /> {quotaChecking === p.id ? '…' : 'Check'}
              </button>
              {!p.isSystem && (
                <button type="button" className="ui-button settings-danger" disabled={busy} aria-label={`Delete profile ${p.name}`} title="Delete profile" onClick={() => void removeProfile(p.id, p.name)}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
          {quotaByProfile[p.id] && <small className="agy-profile-quota">{quotaByProfile[p.id]}</small>}
        </li>
      ))}
    </ul>

    <form className="agy-profile-add" onSubmit={(e) => void createProfile(e)}>
      <input
        type="text"
        placeholder="New sandbox profile name (e.g. Work, Acc 2)"
        value={newProfileName}
        onChange={e => setNewProfileName(e.target.value)}
        maxLength={64}
        disabled={busy}
      />
      <button type="submit" className="ui-button settings-secondary" disabled={busy || !newProfileName.trim()}>
        <Plus size={14} /> Add profile
      </button>
    </form>
  </section>;
}

export function WorkspaceSettings({ user, roots, projects = [], initialTab = 'accounts', onCodexChange, onSkillsChanged }: {
  user: AuthUser; roots: AllowedRoot[]; projects?: Project[]; initialTab?: SettingsTab; onCodexChange: (state: CodexAccountState) => void; onSkillsChanged?: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const admin = user.role === 'admin';
  const visible = sections.filter(section => !section.admin || admin);
  const active = visible.find(section => section.id === tab) ?? visible[0];
  return <div className="ide-settings">
    <nav className="ide-settings-nav" aria-label="Settings sections">
      {visible.map(({ id, label, icon: Icon }) => <button key={id} type="button" className="ui-button" aria-current={active.id === id ? 'page' : undefined} onClick={() => setTab(id)}><Icon size={15} /> {label}</button>)}
    </nav>
    <div className="ide-settings-content settings-stack" key={active.id}>
      <header className="settings-page-heading"><h2>{active.label}</h2><p>{active.description}</p></header>
      {active.id === 'accounts' && <>
        <section className="settings-card" aria-labelledby="profile-heading">
          <header className="settings-card-heading"><UserRound size={17} /><h3 id="profile-heading">Workspace account</h3></header>
          <dl className="settings-profile"><div><dt>Signed in as</dt><dd>{user.username}</dd></div><div><dt>Role</dt><dd>{admin ? 'Administrator' : 'Scoped user'}</dd></div></dl>
          <PasswordDisclosure user={user} />
        </section>
        {admin && <><AgyAccount /><CodexAccount onChange={onCodexChange} /></>}
      </>}
      {active.id === 'users' && admin && <UsersSettings currentUser={user} projects={projects} />}
      {active.id === 'skills' && <SkillsSettings onChanged={onSkillsChanged} />}
      {active.id === 'server' && admin && <ServerSettings onOpenAccounts={() => setTab('accounts')} />}
      {active.id === 'audit' && admin && <AuditSettings />}
      {active.id === 'partitions' && <section className="settings-card" aria-labelledby="folders-heading">
        <header className="settings-card-heading"><FolderLock size={17} /><h3 id="folders-heading">Allowed project folders</h3></header>
        {admin && <p>To change this list, edit <code>ALLOWED_ROOTS</code> in the server <code>.env</code> and restart the service.</p>}
        {roots.length === 0 ? <p>No allowed project folders are configured.</p> : <ul className="settings-audit-list">{roots.map(root => <li key={root.id}><div className="settings-card-toolbar"><strong>{root.label}</strong><span className="settings-status" data-tone={root.exists ? 'positive' : 'warning'}>{root.exists ? 'Available' : 'Unavailable'}</span></div><code className="settings-audit-target">{root.path}</code></li>)}</ul>}
      </section>}
    </div>
  </div>;
}
