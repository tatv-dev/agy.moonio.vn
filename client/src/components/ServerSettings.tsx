import { useEffect, useMemo, useState } from 'react';
import { Database, FolderCheck, RefreshCw, Server, Trash2, Users } from 'lucide-react';
import { api } from '../lib/api';

type RuntimeCheck = { runAs?: string; id: 'agy' | 'codex'; cli: 'available' | 'unavailable' | 'unknown'; auth: 'signed_in' | 'signed_out' | 'unknown'; detail: string };
type RuntimeStatus = { checkedAt: number | string; runtimes: RuntimeCheck[] };
type CacheStatus = { caches: { id: string; label: string; entries: number }[] };

type SystemUser = { name: string; uid: number; gid: number; primaryGroup: string; home: string; shell: string; system: boolean };
type SystemGroup = { name: string; gid: number; members: string[] };
type CliIdentitiesResponse = {
  platform: string;
  canSwitchUser: boolean;
  serviceAccount: { user: string; group: string; uid: number | null; gid: number | null; label: string };
  envDefaults: { agy: string; codex: string };
  current: { agy: string; codex: string };
  users: SystemUser[];
  groups: SystemGroup[];
};
type DirectoryAccessEntry = {
  path: string;
  label: string;
  kind: 'project' | 'allowed_root' | 'codex_profile';
  exists: boolean;
  owner: string | null;
  mode: string | null;
  read: boolean;
  write: boolean;
  execute: boolean;
};
type DirectoryAccessResponse = {
  runAs: string;
  resolvedAs: string;
  paths: DirectoryAccessEntry[];
};

const runtimeLabel = { agy: 'Antigravity · AGY', codex: 'OpenAI · Codex' };
const cliLabel = { available: 'Runnable', unavailable: 'Unavailable', unknown: 'Not verified' };
const authLabel = { signed_in: 'Signed in', signed_out: 'Not signed in', unknown: 'Not verified' };
const pathKindLabel: Record<DirectoryAccessEntry['kind'], string> = {
  project: 'Project',
  allowed_root: 'Allowed root',
  codex_profile: 'Codex profile',
};
const message = (err: unknown, fallback: string) => err instanceof Error ? err.message : fallback;

function splitRunAs(raw: string): { user: string; group: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { user: '', group: '' };
  const [user = '', group = ''] = trimmed.split(':');
  return { user, group };
}

export function ServerSettings({ onOpenAccounts }: { onOpenAccounts: () => void }) {
  const [status, setStatus] = useState<RuntimeStatus>();
  const [caches, setCaches] = useState<CacheStatus>();
  const [checking, setChecking] = useState(true);
  const [loadingCache, setLoadingCache] = useState(true);
  const [checkError, setCheckError] = useState('');
  const [cacheError, setCacheError] = useState('');
  const [notice, setNotice] = useState('');
  const [cycle, setCycle] = useState(0);
  const [cacheCycle, setCacheCycle] = useState(0);
  const [confirming, setConfirming] = useState<string>();
  const [clearing, setClearing] = useState<string>();

  const [identities, setIdentities] = useState<CliIdentitiesResponse>();
  const [identitiesLoading, setIdentitiesLoading] = useState(true);
  const [identitiesError, setIdentitiesError] = useState('');
  const [identitiesNotice, setIdentitiesNotice] = useState('');
  const [savingIdentities, setSavingIdentities] = useState(false);
  const [showSystemUsers, setShowSystemUsers] = useState(false);

  const [agyUser, setAgyUser] = useState('');
  const [agyGroup, setAgyGroup] = useState('');
  const [codexUser, setCodexUser] = useState('');
  const [codexGroup, setCodexGroup] = useState('');

  const [probeUser, setProbeUser] = useState('');
  const [probeGroup, setProbeGroup] = useState('');
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [accessError, setAccessError] = useState('');
  const [accessResult, setAccessResult] = useState<DirectoryAccessResponse>();

  useEffect(() => {
    const controller = new AbortController();
    api<RuntimeStatus>('/api/system/runtime-status', { cache: 'no-store', signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setStatus(next); })
      .catch(err => { if (!controller.signal.aborted) setCheckError(message(err, 'Could not check the server.')); })
      .finally(() => { if (!controller.signal.aborted) { setChecking(false); setLoadingCache(true); setCacheCycle(v => v + 1); } });
    return () => controller.abort();
  }, [cycle]);

  useEffect(() => {
    if (cacheCycle === 0) return;
    const controller = new AbortController();
    api<CacheStatus>('/api/system/cache', { cache: 'no-store', signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setCaches(next); })
      .catch(err => { if (!controller.signal.aborted) setCacheError(message(err, 'Could not load cache information.')); })
      .finally(() => { if (!controller.signal.aborted) setLoadingCache(false); });
    return () => controller.abort();
  }, [cacheCycle]);

  useEffect(() => {
    const controller = new AbortController();
    setIdentitiesLoading(true);
    api<CliIdentitiesResponse>('/api/system/cli-identities', { cache: 'no-store', signal: controller.signal })
      .then(next => {
        if (controller.signal.aborted) return;
        setIdentities(next);
        const a = splitRunAs(next.current.agy);
        const c = splitRunAs(next.current.codex);
        setAgyUser(a.user);
        setAgyGroup(a.group);
        setCodexUser(c.user);
        setCodexGroup(c.group);
        setProbeUser(c.user || a.user);
        setProbeGroup(c.group || a.group);
      })
      .catch(err => { if (!controller.signal.aborted) setIdentitiesError(message(err, 'Could not load CLI user/group settings.')); })
      .finally(() => { if (!controller.signal.aborted) setIdentitiesLoading(false); });
    return () => controller.abort();
  }, []);

  const visibleUsers = useMemo(() => {
    if (!identities) return [];
    const pinned = new Set([agyUser, codexUser, probeUser].filter(Boolean));
    return identities.users.filter(u => showSystemUsers || !u.system || pinned.has(u.name));
  }, [identities, showSystemUsers, agyUser, codexUser, probeUser]);

  function handleUserChange(which: 'agy' | 'codex' | 'probe', nextUser: string) {
    const primary = identities?.users.find(u => u.name === nextUser)?.primaryGroup ?? '';
    if (which === 'agy') {
      setAgyUser(nextUser);
      setAgyGroup(nextUser ? primary : '');
    } else if (which === 'codex') {
      setCodexUser(nextUser);
      setCodexGroup(nextUser ? primary : '');
    } else {
      setProbeUser(nextUser);
      setProbeGroup(nextUser ? primary : '');
    }
  }

  async function saveIdentities() {
    if (savingIdentities) return;
    setSavingIdentities(true);
    setIdentitiesError('');
    setIdentitiesNotice('');
    try {
      const agy = agyUser ? `${agyUser}:${agyGroup || agyUser}` : '';
      const codex = codexUser ? `${codexUser}:${codexGroup || codexUser}` : '';
      const next = await api<CliIdentitiesResponse>('/api/system/cli-identities', {
        method: 'PUT',
        body: JSON.stringify({ agy, codex }),
      });
      setIdentities(next);
      setIdentitiesNotice('Saved CLI user/group settings. New turns and runtime checks will use the updated accounts.');
      setChecking(true);
      setCycle(v => v + 1);
    } catch (err) {
      setIdentitiesError(message(err, 'Could not save CLI user/group settings.'));
    } finally {
      setSavingIdentities(false);
    }
  }

  async function runAccessCheck(customRunAs?: string) {
    if (checkingAccess) return;
    setCheckingAccess(true);
    setAccessError('');
    try {
      const runAs = customRunAs !== undefined
        ? customRunAs
        : (probeUser ? `${probeUser}:${probeGroup || probeUser}` : '');
      const res = await api<DirectoryAccessResponse>('/api/system/cli-identities/check-access', {
        method: 'POST',
        body: JSON.stringify({ runAs }),
      });
      setAccessResult(res);
    } catch (err) {
      setAccessError(message(err, 'Could not check directory access.'));
    } finally {
      setCheckingAccess(false);
    }
  }

  async function clear(id: string, label: string) {
    if (checking || loadingCache || clearing) return;
    setClearing(id); setCacheError(''); setNotice('');
    try {
      const next = await api<CacheStatus>('/api/system/cache/clear', { method: 'POST', body: JSON.stringify({ id }) });
      setCaches(next); setConfirming(undefined);
      setNotice(`${label} cache cleared.`);
      if (id === 'runtime-status') setStatus(undefined);
    } catch (err) { setCacheError(message(err, 'Could not clear the cache.')); }
    finally { setClearing(undefined); }
  }

  return <>
    <section className="settings-card" aria-labelledby="runtime-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading"><Server size={17} /><h3 id="runtime-heading">Provider readiness</h3></header>
        <button type="button" className="ui-button settings-secondary" disabled={checking || loadingCache || !!clearing} onClick={() => { setChecking(true); setCheckError(''); setCacheError(''); setConfirming(undefined); setNotice(''); setCycle(v => v + 1); }}><RefreshCw size={14} /> {status ? 'Refresh' : 'Check now'}</button>
      </div>
      <p>Checks the CLI and sign-in separately using the server configuration. No conversation or model request is sent.</p>
      {checking && <p role="status">Checking server…</p>}
      {checkError && <p className="chat-error" role="alert">{checkError}{status && ' Showing the last successful check.'}</p>}
      {status && <>
        <ul className="settings-audit-list">{status.runtimes.map(runtime => <li key={runtime.id}>
          <div className="settings-card-toolbar"><strong>{runtimeLabel[runtime.id]}</strong><span className="settings-status" data-tone={runtime.cli === 'available' && runtime.auth === 'signed_in' ? 'positive' : 'warning'}>{runtime.cli === 'available' && runtime.auth === 'signed_in' ? 'CLI and sign-in OK' : 'Not confirmed ready'}</span></div>
          <dl className="settings-profile"><div><dt>CLI</dt><dd>{cliLabel[runtime.cli]}</dd></div><div><dt>Sign-in</dt><dd>{authLabel[runtime.auth]}</dd></div></dl>
          {runtime.runAs && <p>Configured user/group: <code>{runtime.runAs}</code></p>}
          <p>{runtime.detail}</p>
        </li>)}</ul>
        <p>Last checked: {new Date(status.checkedAt).toLocaleString()}</p>
      </>}
      <div className="settings-actions"><button type="button" className="ui-button settings-secondary" onClick={onOpenAccounts}>Manage provider accounts</button></div>
    </section>

    <section className="settings-card" aria-labelledby="cli-identity-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading"><Users size={17} /><h3 id="cli-identity-heading">CLI user &amp; group</h3></header>
        {identities && identities.platform === 'linux' && (
          <label className="text-xs flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showSystemUsers} onChange={e => setShowSystemUsers(e.target.checked)} />
            Show system accounts
          </label>
        )}
      </div>
      <p>Choose which Linux user and group run Antigravity CLI and Codex CLI. Leave blank to inherit the service account{identities ? ` (${identities.serviceAccount.label})` : ''}.</p>
      {identitiesLoading && <p role="status">Loading system users and groups…</p>}
      {identitiesError && <p className="chat-error" role="alert">{identitiesError}</p>}
      {identitiesNotice && <p className="settings-positive" role="status">{identitiesNotice}</p>}
      {identities && !identities.canSwitchUser && (
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Switching OS user/group requires running the AGY Control service as <code>root</code> on Linux. You can still inspect directory access below.
        </p>
      )}
      {identities && (
        <div className="space-y-3">
          <div className="settings-form">
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                Antigravity · AGY user {identities.envDefaults.agy ? <small>(env default: <code>{identities.envDefaults.agy}</code>)</small> : null}
                <select value={agyUser} disabled={!identities.canSwitchUser || savingIdentities} onChange={e => handleUserChange('agy', e.target.value)}>
                  <option value="">Inherit service ({identities.serviceAccount.label})</option>
                  {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                </select>
              </label>
              <label>
                Antigravity · AGY group
                <select value={agyGroup} disabled={!identities.canSwitchUser || !agyUser || savingIdentities} onChange={e => setAgyGroup(e.target.value)}>
                  <option value="">Select group…</option>
                  {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                </select>
              </label>
              <label>
                OpenAI · Codex user {identities.envDefaults.codex ? <small>(env default: <code>{identities.envDefaults.codex}</code>)</small> : null}
                <select value={codexUser} disabled={!identities.canSwitchUser || savingIdentities} onChange={e => handleUserChange('codex', e.target.value)}>
                  <option value="">Inherit service ({identities.serviceAccount.label})</option>
                  {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                </select>
              </label>
              <label>
                OpenAI · Codex group
                <select value={codexGroup} disabled={!identities.canSwitchUser || !codexUser || savingIdentities} onChange={e => setCodexGroup(e.target.value)}>
                  <option value="">Select group…</option>
                  {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                </select>
              </label>
            </div>
            <div className="settings-actions">
              <button type="button" className="ui-button work-primary" disabled={!identities.canSwitchUser || savingIdentities} onClick={() => void saveIdentities()}>
                {savingIdentities ? 'Saving…' : 'Save CLI accounts'}
              </button>
            </div>
          </div>

          <div className="pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
            <header className="settings-card-heading mb-2"><FolderCheck size={16} /><h4>Directory access check</h4></header>
            <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>Test effective Read / Write / Execute permissions on projects, allowed roots, and the Codex profile.</p>
            <div className="grid gap-3 sm:grid-cols-2 mb-2">
              <label>
                Check as user
                <select value={probeUser} disabled={checkingAccess} onChange={e => handleUserChange('probe', e.target.value)}>
                  <option value="">Service account ({identities.serviceAccount.label})</option>
                  {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                </select>
              </label>
              <label>
                Check as group
                <select value={probeGroup} disabled={!probeUser || checkingAccess} onChange={e => setProbeGroup(e.target.value)}>
                  <option value="">Select group…</option>
                  {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                </select>
              </label>
            </div>
            <div className="settings-actions">
              <button type="button" className="ui-button settings-secondary" disabled={checkingAccess} onClick={() => void runAccessCheck()}>
                {checkingAccess ? 'Checking…' : 'Check selected'}
              </button>
              <button type="button" className="ui-button settings-secondary" disabled={checkingAccess} onClick={() => {
                const a = splitRunAs(identities.current.agy);
                setProbeUser(a.user); setProbeGroup(a.group);
                void runAccessCheck(identities.current.agy);
              }}>
                Check AGY ({identities.current.agy || identities.serviceAccount.label})
              </button>
              <button type="button" className="ui-button settings-secondary" disabled={checkingAccess} onClick={() => {
                const c = splitRunAs(identities.current.codex);
                setProbeUser(c.user); setProbeGroup(c.group);
                void runAccessCheck(identities.current.codex);
              }}>
                Check Codex ({identities.current.codex || identities.serviceAccount.label})
              </button>
            </div>
            {accessError && <p className="chat-error mt-2" role="alert">{accessError}</p>}
            {accessResult && (
              <div className="mt-3">
                <p className="text-xs mb-2">Effective permissions as <code>{accessResult.resolvedAs}</code>:</p>
                {accessResult.paths.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--muted)' }}>No projects or allowed roots configured.</p>
                ) : (
                  <ul className="settings-audit-list">
                    {accessResult.paths.map(entry => (
                      <li key={entry.path}>
                        <div className="settings-card-toolbar">
                          <div>
                            <strong>{entry.label}</strong>{' '}
                            <span className="text-xs" style={{ color: 'var(--muted)' }}>({pathKindLabel[entry.kind]})</span>
                            <div><code>{entry.path}</code></div>
                          </div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {!entry.exists ? (
                              <span className="settings-status" data-tone="warning">Missing</span>
                            ) : (
                              <>
                                <span className="settings-status" data-tone={entry.read ? 'positive' : 'warning'}>Read: {entry.read ? 'Yes' : 'No'}</span>
                                <span className="settings-status" data-tone={entry.write ? 'positive' : 'warning'}>Write: {entry.write ? 'Yes' : 'No'}</span>
                                <span className="settings-status" data-tone={entry.execute ? 'positive' : 'warning'}>Exec: {entry.execute ? 'Yes' : 'No'}</span>
                              </>
                            )}
                          </div>
                        </div>
                        {entry.exists && entry.owner && (
                          <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
                            Owner: <code>{entry.owner}</code> · Mode: <code>{entry.mode}</code>
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>

    <section className="settings-card" aria-labelledby="cache-heading">
      <header className="settings-card-heading"><Database size={17} /><h3 id="cache-heading">Server cache</h3></header>
      <p>Only temporary diagnostics stored by AGY Control are listed here. Clearing them does not remove conversations, account credentials, or project files.</p>
      {loadingCache && <p role="status">Loading cache information…</p>}
      {notice && <p className="settings-positive" role="status">{notice}</p>}
      {cacheError && <p className="chat-error" role="alert">{cacheError}</p>}
      {cacheError && !caches && <div className="settings-actions"><button type="button" className="ui-button settings-secondary" disabled={loadingCache} onClick={() => { setCacheError(''); setLoadingCache(true); setCacheCycle(v => v + 1); }}>Retry</button></div>}
      {caches && <ul className="settings-audit-list">{caches.caches.map(cache => <li key={cache.id}>
        <div className="settings-card-toolbar">
          <div><strong>{cache.label}</strong><p>{cache.entries === 1 ? '1 cached entry' : `${cache.entries} cached entries`}</p></div>
          {confirming !== cache.id && <button type="button" className="ui-button settings-secondary" aria-label={`Clear ${cache.label} cache`} disabled={!cache.entries || checking || loadingCache || !!clearing} onClick={() => { setNotice(''); setCacheError(''); setConfirming(cache.id); }}><Trash2 size={14} /> Clear</button>}
        </div>
        {confirming === cache.id && <div className="settings-inline-confirm"><p>Clear this cache? The next check will rebuild it.</p><div className="settings-actions">
          <button type="button" className="ui-button settings-secondary" disabled={!!clearing} onClick={() => setConfirming(undefined)}>Cancel</button>
          <button type="button" className="ui-button settings-danger" disabled={checking || loadingCache || !!clearing} onClick={() => void clear(cache.id, cache.label)}>{clearing ? 'Clearing…' : 'Confirm clear'}</button>
        </div></div>}
      </li>)}</ul>}
    </section>
  </>;
}
