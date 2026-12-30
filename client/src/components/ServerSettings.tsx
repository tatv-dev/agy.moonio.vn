import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpCircle, Check, ChevronDown, Database, FolderCheck, FolderLock, RefreshCw, Server, Trash2, Users, Wrench, X } from 'lucide-react';
import { api } from '../lib/api';
import type { AllowedRoot } from '../lib/types';

type RuntimeId = 'agy' | 'codex' | 'opencode';
type RuntimeCheck = { runAs?: string; liveProcesses?: { profileId: string; pid: number; runAs: string }[]; id: RuntimeId; cli: 'available' | 'unavailable' | 'unknown'; auth: 'signed_in' | 'signed_out' | 'unknown'; version?: string; detail: string };
type RuntimeStatus = { checkedAt: number | string; runtimes: RuntimeCheck[] };
type CliUpdateInfo = { id: RuntimeId; currentVersion: string | null; latestVersion: string | null; updateAvailable: boolean; error?: string };
type RuntimeUpdatesResponse = { checkedAt: string; updates: { agy: CliUpdateInfo; codex: CliUpdateInfo; opencode?: CliUpdateInfo } };
type CliUpdateResult = { id: RuntimeId; ok: boolean; previousVersion: string | null; version: string | null; detail: string };
type CacheStatus = { caches: { id: string; label: string; location?: string; provider?: string; locations?: string[]; entries: number; bytes?: number }[] };

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

type SystemUser = { name: string; uid: number; gid: number; primaryGroup: string; home: string; shell: string; system: boolean };
type SystemGroup = { name: string; gid: number; members: string[] };
type OwnershipReport = {
  owner: string;
  profiles: { id: string; name: string; before?: number; changed?: number; mismatches?: number; accessOk?: boolean; accessError?: string; error?: string; status?: string }[];
};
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
  sandbox?: { status: 'ok' | 'failed' | 'skipped'; detail: string };
};

const runtimeLabel: Record<RuntimeId, string> = { agy: 'Antigravity · AGY', codex: 'OpenAI · Codex', opencode: 'OpenCode CLI' };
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

export function ServerSettings({ roots }: { roots: AllowedRoot[]; onOpenAccounts?: () => void }) {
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
  const [updates, setUpdates] = useState<RuntimeUpdatesResponse['updates']>();
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatingId, setUpdatingId] = useState<RuntimeId>();
  const [updateNotice, setUpdateNotice] = useState('');
  const [updateError, setUpdateError] = useState('');

  const [identities, setIdentities] = useState<CliIdentitiesResponse>();
  const [identitiesLoading, setIdentitiesLoading] = useState(true);
  const [identitiesError, setIdentitiesError] = useState('');
  const [identitiesNotice, setIdentitiesNotice] = useState('');
  const [savingIdentities, setSavingIdentities] = useState(false);
  const [ownership, setOwnership] = useState<OwnershipReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [syncingProfile, setSyncingProfile] = useState(false);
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

  useEffect(() => {
    if (identities?.platform !== 'linux') return;
    const controller = new AbortController();
    setScanning(true);
    setOwnership(null);
    api<{ report: OwnershipReport | null }>('/api/system/cli-identities/codex-ownership', { cache: 'no-store', signal: controller.signal })
      .then(({ report }) => { if (!controller.signal.aborted) setOwnership(report); })
      .catch(err => { if (!controller.signal.aborted) setIdentitiesError(message(err, 'Could not inspect Codex profiles.')); })
      .finally(() => { if (!controller.signal.aborted) setScanning(false); });
    return () => controller.abort();
  }, [identities]);

  const unsavedCodex = (codexUser ? codexUser + ':' + (codexGroup || codexUser) : '') !== identities?.current.codex;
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

  async function syncCodexProfileOwner() {
    if (syncingProfile || !ownership || unsavedCodex) return;
    if (!window.confirm('Sync all registered Codex profiles to ' + ownership.owner + '? Idle Codex processes will restart. Back up the profiles before continuing.')) return;
    setSyncingProfile(true);
    setIdentitiesError('');
    setIdentitiesNotice('');
    try {
      const res = await api<{ report: OwnershipReport }>('/api/system/cli-identities/fix-codex-profile', {
        method: 'POST', body: JSON.stringify({ owner: ownership.owner }),
      });
      setOwnership(res.report);
      window.dispatchEvent(new Event('codex-profiles-changed'));
      if (res.report.profiles.some(p => p.error || p.accessOk === false || p.mismatches)) setIdentitiesError('Some Codex profiles need attention. See details below.');
      else setIdentitiesNotice('Verified profile ownership: ' + res.report.owner);
      setChecking(true);
      setCycle(v => v + 1);
    } catch (err) {
      setIdentitiesError(message(err, 'Could not sync Codex profile ownership.'));
    } finally {
      setSyncingProfile(false);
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

  async function checkUpdates() {
    if (checkingUpdates || updatingId) return;
    setCheckingUpdates(true);
    setUpdateError('');
    setUpdateNotice('');
    try {
      const res = await api<RuntimeUpdatesResponse>('/api/system/runtime-updates', { cache: 'no-store' });
      setUpdates(res.updates);
    } catch (err) {
      setUpdateError(message(err, 'Could not check for CLI updates.'));
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function runCliUpdate(id: RuntimeId) {
    if (updatingId || checkingUpdates) return;
    if (!window.confirm(`Update ${runtimeLabel[id]} to the latest version?`)) return;
    setUpdatingId(id);
    setUpdateError('');
    setUpdateNotice('');
    try {
      const res = await api<CliUpdateResult>('/api/system/runtime-update', {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
      setUpdateNotice(res.detail || `${runtimeLabel[id]} updated to ${res.version ?? 'latest'}.`);
      setChecking(true);
      setCycle(v => v + 1);
      const latest = await api<RuntimeUpdatesResponse>('/api/system/runtime-updates', { cache: 'no-store' }).catch(() => null);
      if (latest) setUpdates(latest.updates);
    } catch (err) {
      setUpdateError(message(err, `Could not update ${runtimeLabel[id]}.`));
    } finally {
      setUpdatingId(undefined);
    }
  }

  async function clear(id: string, label: string, history = false) {
    if (checking || loadingCache || clearing) return;
    if (history && !window.confirm(`Permanently delete chat history for ${label}?\nThis cannot be undone.`)) return;
    setClearing(id); setCacheError(''); setNotice('');
    try {
      const next = await api<CacheStatus>('/api/system/cache/clear', { method: 'POST', body: JSON.stringify({ id }) });
      setCaches(next); setConfirming(undefined);
      if (history) {
        const remaining = next.caches.find(row => row.id === id)?.entries;
        window.alert(remaining ? `${label}: ${remaining} files remain after clearing history.` : `Chat history cleared for ${label}.`);
      } else setNotice(`${label} cache cleared.`);
      if (id === 'runtime-status') setStatus(undefined);
    } catch (err) {
      if (history) window.alert(`${label}: ${message(err, 'Could not clear chat history.')}`);
      else setCacheError(message(err, 'Could not clear the cache.'));
    }
    finally { setClearing(undefined); }
  }

  return <>
    <section className="settings-card" aria-labelledby="runtime-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading"><Server size={17} /><h3 id="runtime-heading">Provider readiness</h3></header>
        <div className="settings-actions">
          <button
            type="button"
            className="ui-button settings-secondary settings-header-btn"
            disabled={checking || checkingUpdates || !!updatingId}
            onClick={() => void checkUpdates()}
          >
            <ArrowUpCircle size={14} aria-hidden="true" />
            {checkingUpdates ? 'Checking…' : 'Check updates'}
          </button>
          <button type="button" className="ui-button settings-secondary settings-icon-btn" aria-label={status ? 'Refresh' : 'Check now'} title={status ? 'Refresh' : 'Check now'} disabled={checking || loadingCache || !!clearing || !!updatingId} onClick={() => { setChecking(true); setCheckError(''); setCacheError(''); setUpdateError(''); setUpdateNotice(''); setConfirming(undefined); setNotice(''); setCycle(v => v + 1); }}><RefreshCw size={16} aria-hidden="true" /></button>
        </div>
      </div>
      <p>Checks the CLI and sign-in separately using the server configuration. No conversation or model request is sent.</p>
      {checking && <p role="status">Checking server…</p>}
      {checkError && <p className="chat-error" role="alert">{checkError}{status && ' Showing the last successful check.'}</p>}
      {updateError && <p className="chat-error" role="alert">{updateError}</p>}
      {updateNotice && <p className="sr-only" role="status">{updateNotice}</p>}
      {status && <>
        <ul className="settings-audit-list">{status.runtimes.map(runtime => {
          const updateInfo = updates?.[runtime.id];
          return <li key={runtime.id}>
            <div className="settings-card-toolbar">
              <strong>{runtimeLabel[runtime.id]}</strong>
              <div className="settings-actions">
                {updateInfo && (
                  updateInfo.error ? (
                    <span className="settings-status" data-tone="warning" title={updateInfo.error}>Update check failed</span>
                  ) : updateInfo.updateAvailable && updateInfo.latestVersion ? (
                    <span className="settings-status" data-tone="warning">Update available: v{updateInfo.latestVersion}</span>
                  ) : updateInfo.latestVersion ? (
                    <span className="settings-status" data-tone="positive">Up to date (v{updateInfo.latestVersion})</span>
                  ) : null
                )}
                <span className="settings-status" data-tone={runtime.cli === 'available' && runtime.auth === 'signed_in' ? 'positive' : 'warning'}>{runtime.cli === 'available' && runtime.auth === 'signed_in' ? 'CLI and sign-in OK' : 'Not confirmed ready'}</span>
                {runtime.cli === 'available' && (
                  <button
                    type="button"
                    className="ui-button settings-secondary settings-compact-btn"
                    disabled={!!updatingId || checking}
                    onClick={() => void runCliUpdate(runtime.id)}
                  >
                    <ArrowUpCircle size={13} aria-hidden="true" />
                    {updatingId === runtime.id ? 'Updating…' : 'Update'}
                  </button>
                )}
              </div>
            </div>
            <dl className="settings-profile"><div><dt>CLI</dt><dd>{cliLabel[runtime.cli]}</dd></div><div><dt>Version</dt><dd><code>{runtime.version || '—'}</code></dd></div><div><dt>Sign-in</dt><dd>{authLabel[runtime.auth]}</dd></div></dl>
          {runtime.runAs && <p>Configured user/group: <code>{runtime.runAs}</code></p>}
          {runtime.id === 'codex' && runtime.liveProcesses !== undefined && (
            <p>
              Running process:{' '}
              {runtime.liveProcesses.length === 0 ? (
                'Not running'
              ) : (
                runtime.liveProcesses.map((proc, idx) => (
                  <span key={`${proc.profileId}-${proc.pid}`}>
                    {idx > 0 && ', '}
                    <code>{proc.runAs}</code> (PID {proc.pid})
                    {runtime.runAs && proc.runAs !== runtime.runAs && (
                      <> <span className="settings-status" data-tone="warning">Mismatch with configured</span></>
                    )}
                  </span>
                ))
              )}
            </p>
          )}
          <p>{runtime.detail}</p>
        </li>;
        })}</ul>
        <p>Last checked: {new Date(status.checkedAt).toLocaleString()}</p>
      </>}
    </section>

    <section className="settings-card" aria-labelledby="cli-identity-heading">
      <div className="settings-card-toolbar">
        <header className="settings-card-heading"><Users size={17} /><h3 id="cli-identity-heading">CLI user &amp; group</h3></header>
        {identities && identities.platform === 'linux' && (
          <label className="settings-toggle">
            <input type="checkbox" checked={showSystemUsers} onChange={e => setShowSystemUsers(e.target.checked)} />
            Show system accounts
          </label>
        )}
      </div>
      <p>Assign which Linux user and group run each CLI. Service account: <code>{identities ? identities.serviceAccount.label : '…'}</code>.</p>
      {identitiesLoading && <p role="status">Loading system users and groups…</p>}
      {identitiesError && <p className="chat-error" role="alert">{identitiesError}</p>}
      {identitiesNotice && <p className="sr-only" role="status">{identitiesNotice}</p>}
      {identities && !identities.canSwitchUser && (
        <p>Switching OS user/group requires running the AGY Control service as <code>root</code> on Linux. You can still inspect directory access below.</p>
      )}
      {identities && (
        <>
          <div className="settings-table-wrap">
            <table className="settings-table">
              <thead>
                <tr>
                  <th>CLI</th>
                  <th>User</th>
                  <th>Group</th>
                  <th>Env default</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Antigravity · AGY</strong></td>
                  <td>
                    <span className="settings-select-wrap">
                      <select className="settings-select" aria-label="Antigravity user" value={agyUser} disabled={!identities.canSwitchUser || savingIdentities} onChange={e => handleUserChange('agy', e.target.value)}>
                        <option value="">Inherit ({identities.serviceAccount.label})</option>
                        {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                      </select>
                      <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                    </span>
                  </td>
                  <td>
                    <span className="settings-select-wrap">
                      <select className="settings-select" aria-label="Antigravity group" value={agyGroup} disabled={!identities.canSwitchUser || !agyUser || savingIdentities} onChange={e => setAgyGroup(e.target.value)}>
                        <option value="">Select group…</option>
                        {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                      </select>
                      <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                    </span>
                  </td>
                  <td><code>{identities.envDefaults.agy || '—'}</code></td>
                  <td>
                    <div className="settings-table-actions">
                      <button
                        type="button"
                        className="ui-button settings-secondary settings-icon-btn"
                        title="Check access for Antigravity" aria-label="Check access for Antigravity"
                        disabled={checkingAccess}
                        onClick={() => {
                          const runAs = agyUser ? `${agyUser}:${agyGroup || agyUser}` : '';
                          setProbeUser(agyUser);
                          setProbeGroup(agyGroup);
                          void runAccessCheck(runAs);
                        }}
                      >
                        <FolderCheck size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td><strong>OpenAI · Codex</strong></td>
                  <td>
                    <span className="settings-select-wrap">
                      <select className="settings-select" aria-label="Codex user" value={codexUser} disabled={!identities.canSwitchUser || savingIdentities} onChange={e => handleUserChange('codex', e.target.value)}>
                        <option value="">Inherit ({identities.serviceAccount.label})</option>
                        {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                      </select>
                      <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                    </span>
                  </td>
                  <td>
                    <span className="settings-select-wrap">
                      <select className="settings-select" aria-label="Codex group" value={codexGroup} disabled={!identities.canSwitchUser || !codexUser || savingIdentities} onChange={e => setCodexGroup(e.target.value)}>
                        <option value="">Select group…</option>
                        {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                      </select>
                      <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                    </span>
                  </td>
                  <td><code>{identities.envDefaults.codex || '—'}</code></td>
                  <td>
                    <div className="settings-table-actions">
                      <button
                        type="button"
                        className="ui-button settings-secondary settings-icon-btn"
                        title="Check access for Codex" aria-label="Check access for Codex"
                        disabled={checkingAccess}
                        onClick={() => {
                          const runAs = codexUser ? `${codexUser}:${codexGroup || codexUser}` : '';
                          setProbeUser(codexUser);
                          setProbeGroup(codexGroup);
                          void runAccessCheck(runAs);
                        }}
                      >
                        <FolderCheck size={15} aria-hidden="true" />
                      </button>
                      {identities.canSwitchUser && (
                        <button
                          type="button"
                          className="ui-button settings-secondary settings-icon-btn"
                          aria-label="Sync all Codex profile owners" aria-busy={syncingProfile}
                          disabled={syncingProfile || savingIdentities || scanning || !ownership || unsavedCodex}
                          title={unsavedCodex ? 'Save CLI accounts first' : 'Sync all Codex profiles to the saved user/group'}
                          onClick={() => void syncCodexProfileOwner()}
                        >
                          <Wrench size={15} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="settings-actions">
            <button type="button" className="ui-button settings-save settings-icon-btn" title="Save CLI accounts" aria-label="Save CLI accounts" aria-busy={savingIdentities} disabled={!identities.canSwitchUser || savingIdentities || syncingProfile} onClick={() => void saveIdentities()}>
              <Check size={16} aria-hidden="true" />
            </button>
          </div>

          {(scanning || syncingProfile) && <p role="status">{syncingProfile ? 'Syncing and checking Codex profiles…' : 'Checking Codex profile ownership…'}</p>}
          {ownership && !syncingProfile && <div className="agy-profile-quota-list" aria-live="polite">
            <strong>Codex profiles · {ownership.owner}</strong>
            {ownership.profiles.map(p => {
              const tone = p.error || p.accessOk === false ? 'danger' : p.mismatches ? 'warning' : 'positive';
              let labelText = '';
              if (p.error) {
                labelText = p.error;
              } else if (p.accessOk === false) {
                labelText = `Permission error: ${p.accessError}${p.mismatches ? ` · ${p.mismatches} owner mismatches` : ''}`;
              } else if (p.mismatches) {
                labelText = `${p.changed ? p.changed + ' fixed · ' : ''}${p.mismatches} owner mismatches · Access OK${p.status ? ' · ' + p.status : ''}`;
              } else {
                labelText = `${p.changed ? p.changed + ' fixed · ' : ''}Owner & access OK${p.status ? ' · ' + p.status : ''}`;
              }
              return <div key={p.id} className="agy-profile-quota-line">
                <strong>{p.name}</strong>
                <span className="settings-status" data-tone={tone}>{labelText}</span>
              </div>;
            })}
          </div>}

          <div className="settings-divider">
            <header className="settings-card-heading"><FolderCheck size={16} /><h4>Directory access check</h4></header>
            <p>Checks directory permissions (Read / Write / traversal) and tests a real Codex sandbox launch as the selected user/group.</p>
            <div className="settings-access-bar">
              <label className="settings-access-field">
                User
                <span className="settings-select-wrap">
                  <select className="settings-select" value={probeUser} disabled={checkingAccess} onChange={e => handleUserChange('probe', e.target.value)}>
                    <option value="">Service ({identities.serviceAccount.label})</option>
                    {visibleUsers.map(u => <option key={u.name} value={u.name}>{u.name} (uid {u.uid})</option>)}
                  </select>
                  <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                </span>
              </label>
              <label className="settings-access-field">
                Group
                <span className="settings-select-wrap">
                  <select className="settings-select" value={probeGroup} disabled={!probeUser || checkingAccess} onChange={e => setProbeGroup(e.target.value)}>
                    <option value="">Select group…</option>
                    {identities.groups.map(g => <option key={g.name} value={g.name}>{g.name} (gid {g.gid})</option>)}
                  </select>
                  <ChevronDown size={15} className="settings-select-icon" aria-hidden="true" />
                </span>
              </label>
              <button type="button" className="ui-button settings-secondary" disabled={checkingAccess} onClick={() => void runAccessCheck()}>
                <FolderCheck size={14} /> {checkingAccess ? 'Checking…' : 'Check access'}
              </button>
            </div>
            {accessError && <p className="chat-error" role="alert">{accessError}</p>}
            {accessResult && (() => {
              const unwritableProjects = accessResult.paths.filter(p => p.kind === 'project' && p.exists && !p.write);
              return (
                <>
                  <p>Effective permissions as <code>{accessResult.resolvedAs}</code>:</p>
                  {accessResult.sandbox && accessResult.sandbox.status !== 'skipped' && (
                    <div className="settings-sandbox-check">
                      <strong>Codex sandbox:</strong>
                      <span className="settings-status" data-tone={accessResult.sandbox.status === 'ok' ? 'positive' : 'danger'}>
                        {accessResult.sandbox.status === 'ok' ? 'Launch OK' : 'Launch failed'}
                      </span>
                      <span>{accessResult.sandbox.detail}</span>
                    </div>
                  )}
                  {unwritableProjects.length > 0 && (
                    <div className="settings-warning-box" role="alert">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>
                        Workspace write warning: <code>{accessResult.resolvedAs}</code> cannot write to{' '}
                        {unwritableProjects.map(p => p.label).join(', ')}. Codex Turbo mode (workspace-write) and file edits will fail with Permission denied.
                      </span>
                    </div>
                  )}
                  {accessResult.paths.length === 0 ? (
                    <p>No projects or allowed roots configured.</p>
                  ) : (
                    <div className="settings-table-wrap">
                      <table className="settings-table">
                        <thead>
                          <tr>
                            <th>Directory</th>
                            <th>Owner / Mode</th>
                            <th className="settings-cell-center">Read</th>
                            <th className="settings-cell-center">Write</th>
                            <th className="settings-cell-center">Exec</th>
                          </tr>
                        </thead>
                        <tbody>
                          {accessResult.paths.map(entry => (
                            <tr key={entry.path}>
                              <td>
                                <strong>{entry.label}</strong>{' '}
                                <span className="settings-status">{pathKindLabel[entry.kind]}</span>
                                <span className="settings-table-sub"><code>{entry.path}</code></span>
                              </td>
                              <td>
                                {entry.exists ? (
                                  <>
                                    <code>{entry.owner}</code>
                                    <span className="settings-table-sub"><code>{entry.mode}</code></span>
                                  </>
                                ) : (
                                  <span className="settings-status" data-tone="warning">Missing</span>
                                )}
                              </td>
                              <td className="settings-cell-center">
                                {entry.exists ? <span className="settings-status" data-tone={entry.read ? 'positive' : 'danger'}>{entry.read ? 'Yes' : 'No'}</span> : '—'}
                              </td>
                              <td className="settings-cell-center">
                                {entry.exists ? <span className="settings-status" data-tone={entry.write ? 'positive' : 'danger'}>{entry.write ? 'Yes' : 'No'}</span> : '—'}
                              </td>
                              <td className="settings-cell-center">
                                {entry.exists ? <span className="settings-status" data-tone={entry.execute ? 'positive' : 'danger'}>{entry.execute ? 'Yes' : 'No'}</span> : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </>
      )}
    </section>

    <section className="settings-card" aria-labelledby="folders-heading">
      <header className="settings-card-heading"><FolderLock size={17} /><h3 id="folders-heading">Allowed project folders</h3></header>
      <p>To change this list, edit <code>ALLOWED_ROOTS</code> in the server <code>.env</code> and restart the service.</p>
      {roots.length === 0 ? <p>No allowed project folders are configured.</p> : <ul className="settings-audit-list">{roots.map(root => <li key={root.id}><div className="settings-card-toolbar"><strong>{root.label}</strong><span className="settings-status" data-tone={root.exists ? 'positive' : 'warning'}>{root.exists ? 'Available' : 'Unavailable'}</span></div><code className="settings-audit-target">{root.path}</code></li>)}</ul>}
    </section>

    <section className="settings-card" aria-labelledby="cache-heading">
      <header className="settings-card-heading"><Database size={17} /><h3 id="cache-heading">Server cache</h3></header>
      {loadingCache && <p role="status">Loading cache information…</p>}
      {notice && <p className="sr-only" role="status">{notice}</p>}
      {cacheError && <p className="chat-error" role="alert">{cacheError}</p>}
      {cacheError && !caches && <div className="settings-actions"><button type="button" className="ui-button settings-secondary" disabled={loadingCache} onClick={() => { setCacheError(''); setLoadingCache(true); setCacheCycle(v => v + 1); }}>Retry</button></div>}
      {caches && ['AGY CLI', 'Codex CLI', 'Diagnostics'].map(group => {
        const rows = caches.caches.filter(row => (row.provider ?? 'Diagnostics') === group);
        if (!rows.length) return null;
        const history = group !== 'Diagnostics';
        return <div className="cache-group" key={group}>
          <div className="cache-caption"><strong>{group}{history && ' chat history'}</strong>
            <span>{formatBytes(rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0))}</span>
          </div>
          <table aria-label={group + ' cache'}>
            <thead><tr><th>{history ? 'Profile' : 'Check'}</th><th>{history ? 'Files' : 'Entries'}</th><th>Size</th><th aria-label="Actions" /></tr></thead>
            {rows.map(row => {
              const label = group + ' / ' + row.label;
              return <tbody key={row.id}>
                <tr>
                  <td>{row.locations ? <details>
                    <summary>{row.label}</summary>
                    {row.locations.map(location => <code key={location}>{location}</code>)}
                  </details> : row.label}</td>
                  <td>{row.entries.toLocaleString()}</td><td>{formatBytes(row.bytes ?? 0)}</td>
                  <td><button type="button" className="ui-button settings-secondary settings-icon-btn" title={'Clear ' + label} aria-label={'Clear ' + label}
                    disabled={!row.entries || checking || loadingCache || !!clearing || confirming === row.id}
                    onClick={() => {
                      if (history) return void clear(row.id, label, true);
                      setNotice(''); setCacheError(''); setConfirming(row.id);
                    }}><Trash2 size={14} /></button></td>
                </tr>
                {confirming === row.id && <tr><td colSpan={4}><div className="settings-inline-confirm">
                  <p>Clear this diagnostic cache?</p>
                  <div className="settings-actions">
                    <button type="button" className="ui-button popup-btn popup-btn-cancel" aria-label="Cancel" disabled={!!clearing} onClick={() => setConfirming(undefined)}><X size={15} /></button>
                    <button type="button" className="ui-button popup-btn popup-btn-danger" aria-label="Confirm clear" disabled={checking || loadingCache || !!clearing} onClick={() => void clear(row.id, label)}><Check size={15} /></button>
                  </div>
                </div></td></tr>}
              </tbody>;
            })}
          </table>
        </div>;
      })}
    </section>
  </>;
}
