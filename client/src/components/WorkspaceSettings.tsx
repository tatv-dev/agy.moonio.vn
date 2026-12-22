import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, FolderLock, ScrollText, Server, Sparkles, Terminal, UserRound, Users } from 'lucide-react';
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
  authUrl: string | null;
  error: string | null;
};

function AgyAccount() {
  const [status, setStatus] = useState<AgyAuthStatus>();
  const [busy, setBusy] = useState(false);
  const [callback, setCallback] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = status?.state === 'awaiting_auth';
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

  async function act(kind: 'start' | 'cancel' | 'callback') {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (kind === 'callback') {
        await api('/api/agy/auth/callback', { method: 'POST', body: JSON.stringify({ input: callback.trim() }) });
        setCallback(''); setNotice('Sign-in response sent. Waiting for AGY to finish.');
        setStatus(await api<AgyAuthStatus>('/api/agy/auth/status', { cache: 'no-store' }));
      } else {
        setCallback('');
        setStatus(await api<AgyAuthStatus>(`/api/agy/auth/${kind}`, { method: 'POST' }));
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'AGY sign-in request failed.'); }
    finally { setBusy(false); }
  }

  const label = !status ? (error ? 'Status unavailable' : 'Checking sign-in…') : {
    idle: 'No active sign-in request', awaiting_auth: 'Waiting for Google', completed: 'Sign-in flow completed', failed: 'Sign-in failed',
  }[status.state];
  return <section className="settings-card" aria-labelledby="agy-account-heading">
    <header className="settings-card-heading"><Terminal size={17} /><h3 id="agy-account-heading">Google · Antigravity</h3></header>
    <p>AGY uses the server’s CLI profile. The CLI does not report the Google email here.</p>
    <p className="settings-status" role="status">{label}</p>
    {error && <p className="chat-error" role="alert">{error}</p>}
    {status?.state === 'failed' && status.error && <p className="chat-error" role="alert">{status.error}</p>}
    {notice && pending && <p role="status">{notice}</p>}
    {pending ? <>
      <div className="settings-actions">
        {status.authUrl && <a href={status.authUrl} target="_blank" rel="noopener noreferrer" className="ui-button work-primary"><ExternalLink size={14} /> Open Google sign-in</a>}
        <button type="button" disabled={busy} className="ui-button settings-secondary" onClick={() => void act('cancel')}>Cancel sign-in</button>
      </div>
      {status.authUrl && <form className="settings-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (callback.trim()) void act('callback'); }}>
        <label>Redirect URL or authorization code<input type="password" autoComplete="off" value={callback} onChange={e => setCallback(e.target.value)} disabled={busy} required /></label>
        <button className="ui-button settings-secondary" disabled={busy || !callback.trim()}>Complete sign-in</button>
      </form>}
    </> : <div className="settings-actions"><button type="button" className="ui-button settings-secondary" disabled={busy || (!status && !error)} onClick={() => void act('start')}>{busy ? 'Starting…' : 'Start AGY sign-in'}</button></div>}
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
