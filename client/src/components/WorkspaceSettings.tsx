import { ComposerPopover } from './ComposerPopover';
import { DefaultProfileButton, ProfileQuotaLine } from './ProfileControls';
import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Bot, Check, CheckCircle2, ChevronDown, CircleOff, Cpu, ExternalLink, Gauge, Globe, HelpCircle, LogIn, Pencil, Plus, RefreshCw, Route, RotateCcw, ScrollText, Server, Shield, Sparkles, Terminal, Trash2, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import { CodexAccount, type CodexAccountState } from './CodexAccount';
import { ExternalProvidersSettings } from './ExternalProvidersSettings';
import { AuditSettings, PasswordDisclosure } from './SecuritySettings';
import { ServerSettings } from './ServerSettings';
import { ToolcallRulesSettings } from './ToolcallRulesSettings';
import { UsersSettings } from './UsersSettings';
import { UnifiedModelMenu, type AgyModelsState, type CodexCatalogModel } from './UnifiedModelMenu';
import { OrchestrationDialog, type Orchestration } from './ChatOrchestration';
import type { AllowedRoot, AuthUser, ChatProvider, DefaultModelPref, ExternalCatalogModel, LocalCatalogModel, OpenCodeCatalogModel, Project } from '../lib/types';

const sections = [
  { id: 'users', label: 'Users', icon: Users, admin: false },
  { id: 'server', label: 'Server', icon: Server, admin: true },
  { id: 'rules', label: 'Toolcall Rules', icon: Shield, admin: true },
  { id: 'audit', label: 'Audit', icon: ScrollText, admin: true },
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

type AgyProfileQuotaLimit = {
  label: string;
  remaining: string;
  percent: number | null;
  resetsAt: string | null;
};

type AgyProfileQuotaGroup = {
  name: string;
  limits: AgyProfileQuotaLimit[];
};

type AgyProfileQuota = {
  profileId: string;
  profileName: string;
  authState: 'signed_in' | 'signed_out' | 'error' | 'unknown';
  checkedAt: string | null;
  summary: string;
  groups?: AgyProfileQuotaGroup[];
  error?: string;
};

type AgyRouting = {
  fallback: 'user' | 'workspace';
  assignments: Array<{ projectId: string; profileId: string }>;
};

function AgyAccount({ projects, onRoutingChanged }: { projects: Project[]; onRoutingChanged?: () => void }) {
  const [status, setStatus] = useState<AgyAuthStatus>();
  const [profiles, setProfiles] = useState<AgyProfile[]>([]);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [routing, setRouting] = useState<AgyRouting>();
  const [routingError, setRoutingError] = useState('');
  const [routingNotice, setRoutingNotice] = useState('');
  const [routingBusy, setRoutingBusy] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editingProfileName, setEditingProfileName] = useState('');
  const [quotaByProfile, setQuotaByProfile] = useState<Record<string, AgyProfileQuota>>({});
  const [quotaChecking, setQuotaChecking] = useState<string | null>(null);
  const [refreshingAllQuotas, setRefreshingAllQuotas] = useState(false);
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

  async function loadCachedQuotas(force = false) {
    if (force) setRefreshingAllQuotas(true);
    try {
      const data = await api<{ profiles: AgyProfileQuota[]; refreshing: boolean }>(
        `/api/system/agy-usage/profiles${force ? '?refresh=1' : ''}`,
        { cache: 'no-store' },
      );
      setQuotaByProfile(Object.fromEntries(data.profiles.map((q) => [q.profileId, q])));
      return data.refreshing;
    } catch {
      return false;
    } finally {
      if (force) setRefreshingAllQuotas(false);
    }
  }

  useEffect(() => { void refreshProfiles(); }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    void loadCachedQuotas(false).then((refreshing) => {
      if (!cancelled && refreshing) {
        timer = setTimeout(() => { void loadCachedQuotas(false); }, 4000);
      }
    });
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [profiles.length, status?.state]);
  useEffect(() => {
    const controller = new AbortController();
    void api<AgyRouting>('/api/agy/routing', { cache: 'no-store', signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setRouting(data); })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setRoutingError(err instanceof Error ? err.message : 'Could not load project routing.');
      });
    return () => controller.abort();
  }, []);

  const openedProjects = projects.filter((project) => project.last_opened_at !== null);
  const assignments = new Map(routing?.assignments.map(({ projectId, profileId }) => [projectId, profileId]));

  async function saveFallback(fallback: AgyRouting['fallback']) {
    if (routingBusy || !routing) return;
    setRoutingBusy(true); setRoutingError(''); setRoutingNotice('');
    try {
      setRouting(await api<AgyRouting>('/api/agy/routing/fallback', { method: 'PUT', body: JSON.stringify({ fallback }) }));
      setRoutingNotice('Saved');
      onRoutingChanged?.();
    } catch (err) {
      setRoutingError(err instanceof Error ? err.message : 'Could not save fallback.');
    } finally { setRoutingBusy(false); }
  }

  async function saveProjectProfile(projectId: string, profileId: string | null) {
    if (routingBusy || !routing) return;
    setRoutingBusy(true); setRoutingError(''); setRoutingNotice('');
    try {
      setRouting(await api<AgyRouting>(`/api/agy/routing/projects/${encodeURIComponent(projectId)}`, {
        method: 'PUT',
        body: JSON.stringify({ profileId }),
      }));
      setRoutingNotice('Saved');
      onRoutingChanged?.();
    } catch (err) {
      setRoutingError(err instanceof Error ? err.message : 'Could not save project account.');
    } finally { setRoutingBusy(false); }
  }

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
      setNotice(`Workspace default switched to "${name}". Project and user overrides still apply.`);
      onRoutingChanged?.();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not switch profile.'); }
    finally { setBusy(false); }
  }

  async function renameProfile(e: FormEvent, id: string) {
    e.preventDefault();
    const name = editingProfileName.trim();
    if (!name || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ profiles: AgyProfile[] }>(`/api/agy/profiles/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      setProfiles(res.profiles);
      setEditingProfileId(null);
      setEditingProfileName('');
      setNotice(`Renamed profile to "${name}".`);
      onRoutingChanged?.();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not rename profile.'); }
    finally { setBusy(false); }
  }

  async function removeProfile(id: string, name: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ profiles: AgyProfile[]; routing: AgyRouting }>(`/api/agy/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setProfiles(res.profiles);
      setRouting(res.routing);
      setNotice(`Removed profile "${name}".`);
      onRoutingChanged?.();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete profile.'); }
    finally { setBusy(false); }
  }

  async function checkProfileQuota(id: string) {
    if (quotaChecking || refreshingAllQuotas) return;
    setQuotaChecking(id); setError('');
    try {
      const res = await api<{ checkedAt: string | null; summary?: string; authState?: AgyProfileQuota['authState']; groups?: AgyProfileQuotaGroup[]; text: string }>(
        `/api/system/agy-usage?profileId=${encodeURIComponent(id)}&refresh=1`,
        { cache: 'no-store' },
      );
      const firstLine = res.summary || res.text.split(/\r?\n/).find(l => l.trim()) || 'Signed in';
      const profileName = profiles.find(p => p.id === id)?.name ?? id;
      setQuotaByProfile(prev => ({
        ...prev,
        [id]: {
          profileId: id,
          profileName,
          authState: res.authState ?? 'signed_in',
          checkedAt: res.checkedAt ?? new Date().toISOString(),
          summary: firstLine.slice(0, 160),
          groups: res.groups,
        },
      }));
    } catch {
      await loadCachedQuotas(false);
    } finally { setQuotaChecking(null); }
  }

  const signingProfileName = profiles.find(p => p.id === status?.profileId)?.name ?? status?.profileId ?? 'Default';
  const label = !status ? (error ? 'Status unavailable' : 'Checking sign-in…') : {
    idle: '',
    awaiting_auth: `Waiting for Google sign-in (${signingProfileName})`,
    completed: `Sign-in completed (${signingProfileName})`,
    failed: `Sign-in failed (${signingProfileName})`,
  }[status.state];

  return <section className="settings-card" aria-labelledby="agy-account-heading">
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><Terminal size={17} /><h3 id="agy-account-heading">Google · Antigravity</h3></header>
      <div className="agy-profile-actions">
        <button type="button" className="ui-button settings-secondary settings-icon-btn"
          aria-label="Project account routing" title="Project account routing" aria-expanded={routingOpen}
          aria-controls="agy-project-routing" onClick={() => setRoutingOpen(open => !open)}>
          <Route size={15} aria-hidden="true" style={{ color: routingOpen ? 'var(--accent)' : undefined }} />
        </button>
        <button
          type="button"
          className="ui-button settings-secondary settings-icon-btn" aria-label="Refresh all Antigravity profiles"
          disabled={busy || refreshingAllQuotas || quotaChecking !== null}
          onClick={() => void loadCachedQuotas(true)}
          title="Refresh sign-in status and quota for all sandboxes (cached automatically every 5 minutes)"
        >
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div id="agy-project-routing" hidden={!routingOpen}>
      <fieldset className="settings-form agy-routing" disabled={busy || routingBusy || !routing}>
        <legend>Project account routing</legend>
        {routingError && <p className="chat-error" role="alert">{routingError}</p>}
        {openedProjects.length ? (
          <div className="agy-routing-project-list">
            {openedProjects.map((project) => {
              const assignedId = assignments.get(project.id) ?? '';
              return (
                <div key={project.id} className="agy-routing-project">
                  <span className="agy-routing-project-meta">
                    <strong>{project.name}</strong>
                    <small>{project.root_path}</small>
                  </span>
                  <span className="users-select-wrap agy-routing-select">
                    <select
                      aria-label={`AGY account for ${project.name}`}
                      value={assignedId}
                      onChange={(e) => void saveProjectProfile(project.id, e.target.value || null)}
                    >
                      <option value="">Fallback</option>
                      {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                    </select>
                    <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
                  </span>
                </div>
              );
            })}
          </div>
        ) : <p>No previously opened projects yet.</p>}
        <label className="agy-routing-fallback">
          Fallback for unassigned projects
          <span className="users-select-wrap">
            <select value={routing?.fallback ?? 'user'} onChange={(e) => {
              const fallback = e.target.value === 'workspace' ? 'workspace' : 'user';
              void saveFallback(fallback);
            }}>
              <option value="user">User profile, then workspace default</option>
              <option value="workspace">Workspace default only</option>
            </select>
            <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
          </span>
        </label>
        {(routingBusy || routingNotice) && (
          <p className="agy-routing-status" role="status">{routingBusy ? 'Saving…' : routingNotice}</p>
        )}
      </fieldset>
    </div>
    {label && <p className="settings-status" role="status">{label}</p>}
    {error && <p className="chat-error" role="alert">{error}</p>}
    {status?.state === 'failed' && status.error && <p className="chat-error" role="alert">{status.error}</p>}
    {notice && <p className="sr-only" role="status">{notice}</p>}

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
            {editingProfileId === p.id ? (
              <form className="agy-profile-rename" onSubmit={(e) => void renameProfile(e, p.id)}>
                <input
                  type="text"
                  value={editingProfileName}
                  onChange={e => setEditingProfileName(e.target.value)}
                  maxLength={64}
                  disabled={busy}
                  autoFocus
                  aria-label={`New name for ${p.name}`}
                />
                <button type="submit" className="ui-button settings-save settings-icon-btn" disabled={busy || !editingProfileName.trim()} aria-label="Save profile name" title="Save">
                  <Check size={15} aria-hidden="true" />
                </button>
                <button type="button" className="ui-button settings-secondary" disabled={busy} aria-label="Cancel rename" title="Cancel" onClick={() => { setEditingProfileId(null); setEditingProfileName(''); }}>
                  <X size={15} aria-hidden="true" />
                </button>
              </form>
            ) : (
              <>
                <div className="agy-profile-title">
                  {(() => {
                    const q = quotaByProfile[p.id];
                    const authState = q?.authState ?? 'unknown';
                    if (authState === 'signed_in') {
                      return <span title="Signed in"><CheckCircle2 size={15} className="agy-profile-icon is-signed-in" aria-label="Signed in" /></span>;
                    }
                    if (authState === 'signed_out') {
                      return <span title="Not signed in"><CircleOff size={15} className="agy-profile-icon is-signed-out" aria-label="Not signed in" /></span>;
                    }
                    if (authState === 'error') {
                      return <span title={q?.error || 'Authentication error'}><AlertTriangle size={15} className="agy-profile-icon is-error" aria-label="Authentication error" /></span>;
                    }
                    return <span title="Status not checked yet"><HelpCircle size={15} className="agy-profile-icon is-unknown" aria-label="Status unknown" /></span>;
                  })()}
                  <strong>{p.name}</strong>
                  {p.isActive && <span className="settings-status agy-profile-badge" data-tone="positive">Active default</span>}
                </div>
                <div className="agy-profile-actions">
                  <DefaultProfileButton active={p.isActive} busy={busy} name={p.name} onSelect={() => void activateProfile(p.id, p.name)} />
                  <button type="button" className="ui-button settings-secondary" disabled={busy || pending} aria-label={`Sign in to ${p.name}`} title="Sign in" onClick={() => void act('start', p.id)}>
                    <LogIn size={15} aria-hidden="true" />
                  </button>
                  <button type="button" className="ui-button settings-secondary" disabled={busy || refreshingAllQuotas || quotaChecking !== null} aria-busy={quotaChecking === p.id} aria-label={`Check sign-in and quota for ${p.name}`} title="Check sign-in and quota" onClick={() => void checkProfileQuota(p.id)}>
                    <Gauge size={15} aria-hidden="true" />
                  </button>
                  <button type="button" className="ui-button settings-secondary" disabled={busy || p.isSystem} aria-label={`Rename profile ${p.name}`} title={p.isSystem ? 'The server default profile cannot be renamed' : 'Rename profile'} onClick={() => { setEditingProfileId(p.id); setEditingProfileName(p.name); }}>
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                  <button type="button" className="ui-button settings-danger" disabled={busy || p.isSystem} aria-label={`Delete profile ${p.name}`} title={p.isSystem ? 'The server default profile cannot be deleted' : 'Delete profile'} onClick={() => void removeProfile(p.id, p.name)}>
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              </>
            )}
          </div>
          {(() => {
            const q = quotaByProfile[p.id];
            if (!q || q.authState === 'unknown') return null;
            const timeLabel = q.checkedAt
              ? `Updated ${new Date(q.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : '';
            if (q.groups && q.groups.length > 0) {
              return (
                <div className="agy-profile-quota-list">
                  {q.groups.flatMap((group) =>
                    group.limits.map((limit, idx) => (
                      <ProfileQuotaLine key={group.name + limit.label + idx} name={group.name} {...limit} />
                    )),
                  )}
                  {timeLabel && <small className="agy-profile-quota-time">{timeLabel}</small>}
                </div>
              );
            }
            return (
              <div className="agy-profile-quota-row">
                <small className="agy-profile-quota">{q.summary}</small>
                {timeLabel && <small className="agy-profile-quota-time">{timeLabel}</small>}
              </div>
            );
          })()}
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
      <button type="submit" className="ui-button settings-secondary settings-compact-btn" aria-label="Add profile" disabled={busy || !newProfileName.trim()}>
        <Plus size={14} aria-hidden="true" />
        <span>Add</span>
      </button>
    </form>
  </section>;
}

function DefaultModelCard({
  projectId, codexProfileId, codexConnected,
  agyCatalog,
  defaultModel,
  onDefaultModelChange,
}: {
  projectId?: string; codexProfileId?: string; codexConnected: boolean;
  agyCatalog?: AgyModelsState;
  defaultModel: DefaultModelPref | null;
  onDefaultModelChange: (next: DefaultModelPref | null) => void;
}) {
  const [agyModels, setAgyModels] = useState<AgyModelsState | undefined>(agyCatalog);
  const [codexModels, setCodexModels] = useState<CodexCatalogModel[]>([]);
  const [externalModels, setExternalModels] = useState<ExternalCatalogModel[]>([]);
  const [opencodeModels, setOpencodeModels] = useState<OpenCodeCatalogModel[]>([]);
  const [localModels, setLocalModels] = useState<LocalCatalogModel[]>([]);
  const [orchConfig, setOrchConfig] = useState<Orchestration | undefined>(undefined);
  const [orchEnabled, setOrchEnabled] = useState(false);
  const [orchDialogOpen, setOrchDialogOpen] = useState(false);
  const [localCatalogStatus, setLocalCatalogStatus] = useState('');
  const [provider, setProvider] = useState<ChatProvider>(() => defaultModel?.provider ?? 'acp');
  const [modelId, setModelId] = useState(() => defaultModel?.modelId ?? '');
  const [reasoningId, setReasoningId] = useState(() => defaultModel?.reasoningId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  useEffect(() => {
    const onExternalChanged = () => setRefresh(v => v + 1);
    window.addEventListener('external-providers-changed', onExternalChanged);
    return () => window.removeEventListener('external-providers-changed', onExternalChanged);
  }, []);

  useEffect(() => {
    let active = true;
    const loadOrchPref = () => {
      api<{ orchestrationPref?: { enabled: boolean; config: Orchestration | null } | null }>('/api/auth/preferences', { cache: 'no-store' })
        .then(res => {
          if (!active || !res.orchestrationPref) return;
          const cfg = res.orchestrationPref.config ?? undefined;
          setOrchConfig(cfg);
          setOrchEnabled(Boolean(res.orchestrationPref.enabled && cfg));
        })
        .catch(() => {});
    };
    loadOrchPref();
    window.addEventListener('orchestration-pref-changed', loadOrchPref);
    return () => {
      active = false;
      window.removeEventListener('orchestration-pref-changed', loadOrchPref);
    };
  }, []);

  async function saveOrchPref(nextEnabled: boolean, nextConfig?: Orchestration) {
    const cfg = nextConfig ?? orchConfig ?? null;
    setOrchEnabled(Boolean(nextEnabled && cfg));
    if (nextConfig) setOrchConfig(nextConfig);
    setOrchDialogOpen(false);
    try {
      await api('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify({ orchestrationPref: { enabled: Boolean(nextEnabled && cfg), config: cfg } }),
      });
      window.dispatchEvent(new Event('orchestration-pref-changed'));
      setNotice(nextEnabled && cfg ? `AGY Orchestrator enabled (${cfg.mode}).` : 'AGY Orchestrator turned off.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save AGY Orchestrator preference.');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: 'no-store', signal: controller.signal } as const;
    const agyUrl = '/api/agy/models?load=' + (refresh ? 'refresh' : 'auto') + (projectId ? '&projectId=' + encodeURIComponent(projectId) : '');
    const codexUrl = '/api/codex/models' + (codexProfileId ? '?profileId=' + encodeURIComponent(codexProfileId) : '');
    setLoading(true); setCatalogError(''); setAgyModels(agyCatalog); setCodexModels([]); setExternalModels([]); setOpencodeModels([]); setLocalModels([]); setLocalCatalogStatus('');
    const agy = api<{ models: AgyModelsState | null }>(agyUrl, options).then(({ models }) => {
      if (!controller.signal.aborted && models?.options.length) setAgyModels(models);
    });
    const codex = (codexProfileId || codexConnected) && api<{ connected: boolean; models: CodexCatalogModel[] }>(codexUrl, options).then(res => {
      if (!controller.signal.aborted && res.connected) setCodexModels(res.models);
    });
    const external = api<{ models: ExternalCatalogModel[] }>('/api/external/models', options).then(res => {
      if (!controller.signal.aborted) setExternalModels(res.models);
    });
    const opencode = api<{ models: OpenCodeCatalogModel[] }>(`/api/opencode/models${refresh ? '?refresh=1' : ''}`, options).then(res => {
      if (!controller.signal.aborted) setOpencodeModels(res.models);
    }).catch(() => {});
    const local = api<{ models: LocalCatalogModel[] }>('/api/local/models', options).then(res => {
      if (!controller.signal.aborted) {
        setLocalModels(res.models);
        if (!res.models.length) setLocalCatalogStatus('No local models configured.');
      }
    }).catch(() => {
      if (!controller.signal.aborted) setLocalCatalogStatus('Local models are unavailable.');
    });
    void Promise.allSettled([agy, codex, external, opencode, local]).then(results => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (results.slice(0, 3).some(result => result.status === 'rejected')) setCatalogError('Some models could not be loaded. Refresh to retry.');
    });
    return () => controller.abort();
  }, [projectId, codexProfileId, codexConnected, agyCatalog, refresh]);

  const codexReasoningOptions = codexModels.find(m => m.id === modelId)?.efforts ?? [];
  const menuModels = agyModels && {
    ...agyModels, currentId: provider === 'acp' ? modelId || null : null,
    reasoning: agyModels.reasoning && { ...agyModels.reasoning, currentId: reasoningId || null },
  };

  const isSaved = Boolean(
    defaultModel &&
    defaultModel.provider === provider &&
    defaultModel.modelId === modelId.trim() &&
    (defaultModel.reasoningId ?? '') === reasoningId,
  );

  const modelName = (
    provider === 'codex'
      ? codexModels
      : provider === 'external'
        ? externalModels
        : provider === 'opencode'
          ? opencodeModels
          : provider === 'local'
            ? localModels
            : agyModels?.options
  )?.find(m => m.id === modelId)?.name;
  const reasonName = (provider === 'codex' ? codexReasoningOptions : agyModels?.reasoning?.options)?.find(r => r.id === reasoningId)?.name;
  const label = reasonName ? `${modelName ?? modelId} (${reasonName})` : modelName ?? modelId;
  const triggerName = !modelId ? 'CLI default' : modelName ?? (isSaved && defaultModel?.label || modelId);
  const providerLabelText = provider === 'codex' ? 'Codex' : provider === 'external' ? 'External' : provider === 'opencode' ? 'OpenCode' : provider === 'local' ? 'Local' : 'Antigravity';

  async function save() {
    const trimmedModel = modelId.trim();
    if (!trimmedModel || busy || isSaved) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ defaultModel: DefaultModelPref | null }>('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          defaultModel: {
            provider,
            modelId: trimmedModel,
            reasoningId: reasoningId || null,
            label,
          },
        }),
      });
      onDefaultModelChange(res.defaultModel);
      setNotice(`Saved: ${providerLabelText} · ${label}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save default model.');
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ defaultModel: DefaultModelPref | null }>('/api/auth/preferences', {
        method: 'PUT',
        body: JSON.stringify({ defaultModel: null }),
      });
      onDefaultModelChange(res.defaultModel);
      setProvider('acp');
      setModelId('');
      setReasoningId('');
      setNotice('Reset to CLI default model.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset default model.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="default-model-heading">
      <div className="default-model-form">
        <div className="settings-card-toolbar">
          <header className="settings-card-heading"><Cpu size={17} /><h3 id="default-model-heading">Default model</h3></header>
          <div className="settings-actions default-model-actions">
            <button
              type="button" onClick={() => void save()}
              className="ui-button settings-save settings-icon-btn"
              disabled={busy || !modelId.trim() || isSaved}
              aria-label={isSaved ? 'Default model saved' : 'Save default model'}
              title={isSaved ? 'Saved' : 'Save default model'}
            >
              <Check size={15} aria-hidden="true" />
            </button>
            {defaultModel && (
              <button
                type="button"
                className="ui-button settings-secondary"
                disabled={busy}
                aria-label="Reset to CLI default"
                title="Reset to CLI default"
                onClick={() => void reset()}
              >
                <RotateCcw size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <ComposerPopover
          label={`Default model: ${modelName ? label : triggerName}`}
          className="composer-unified-popover"
          disabled={busy}
          trigger={<>
            {!modelId ? <Terminal size={15} /> : provider === 'codex' ? <Bot size={15} /> : provider === 'external' ? <Globe size={15} /> : provider === 'local' ? <Cpu size={15} /> : <Sparkles size={15} />}
            <span title={modelName ? label : triggerName}>
              {triggerName}
              {modelName && reasonName && <small className="composer-trigger-sub"> {reasonName}</small>}
            </span>
            <ChevronDown size={13} aria-hidden="true" style={{ marginInlineStart: 1, marginInlineEnd: 4 }} />
          </>}
        >
          {close => (
            <UnifiedModelMenu selectedProvider={provider} agyModels={menuModels} codexModels={codexModels}
              orchestration={projectId ? {
                mode: orchEnabled ? orchConfig?.mode : undefined,
                savedMode: orchConfig?.mode,
                configure: () => setOrchDialogOpen(true),
                enable: orchConfig ? () => void saveOrchPref(true, orchConfig) : undefined,
                disable: () => void saveOrchPref(false),
              } : undefined}
              externalModels={externalModels} activeExternalModelId={provider === 'external' ? modelId : null}
              opencodeModels={opencodeModels} activeOpenCodeModelId={provider === 'opencode' ? modelId : null}
              localModels={localModels} activeLocalModelId={provider === 'local' ? modelId : null} localCatalogStatus={localCatalogStatus}
              activeCodexModelId={provider === 'codex' ? modelId : null} activeCodexReasoningId={reasoningId || null}
              loading={loading} canViewQuota={false} quotaRevision={0} quotaUsage={undefined} onQuotaUsage={() => {}}
              onRefresh={() => setRefresh(v => v + 1)} onClose={close}
              onSelectModel={(next, id, level) => {
                if (busy || !id) return;
                setProvider(next); setModelId(id); setReasoningId(level ?? ''); setError(''); setNotice('');
              }} />
          )}
        </ComposerPopover>
        {projectId && orchDialogOpen && (
          <OrchestrationDialog
            projectId={projectId}
            main={label || triggerName}
            value={orchConfig}
            onApply={(next) => {
              if (next) void saveOrchPref(true, next);
              else void saveOrchPref(false);
            }}
            onClose={() => setOrchDialogOpen(false)}
          />
        )}
        {catalogError && <p className="chat-error" role="alert">{catalogError}</p>}
        {error && <p className="chat-error" role="alert">{error}</p>}
        {notice && <span className="sr-only" role="status">{notice}</span>}
      </div>
    </section>
  );
}

export function AccountsPanel({
  isAdmin, projects = [], projectId, codexProfileId, codexConnected = false, agyCatalog, defaultModel = null, onDefaultModelChange, onCodexChange, onAgyRoutingChanged,
}: {
  isAdmin: boolean; projects?: Project[]; projectId?: string; codexProfileId?: string; codexConnected?: boolean; agyCatalog?: AgyModelsState; defaultModel?: DefaultModelPref | null; onDefaultModelChange?: (next: DefaultModelPref | null) => void; onCodexChange: (state: CodexAccountState) => void; onAgyRoutingChanged?: () => void;
}) {
  return (
    <div className="ide-settings-content settings-stack">
      <DefaultModelCard
        projectId={projectId} codexProfileId={codexProfileId}
        codexConnected={codexConnected}
        agyCatalog={agyCatalog}
        defaultModel={defaultModel}
        onDefaultModelChange={(next) => onDefaultModelChange?.(next)}
      />
      {isAdmin && <><AgyAccount projects={projects} onRoutingChanged={onAgyRoutingChanged} /><CodexAccount onChange={onCodexChange} /><ExternalProvidersSettings /></>}
    </div>
  );
}

export function WorkspaceSettings({ user, roots, projects = [], initialTab = 'users', onOpenAccounts }: {
  user: AuthUser; roots: AllowedRoot[]; projects?: Project[]; initialTab?: SettingsTab; onOpenAccounts?: () => void;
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
      {active.id === 'users' && (admin ? <UsersSettings currentUser={user} projects={projects} /> : <PasswordDisclosure user={user} />)}
      {active.id === 'server' && admin && <ServerSettings roots={roots} onOpenAccounts={() => onOpenAccounts?.()} />}
      {active.id === 'rules' && admin && <ToolcallRulesSettings />}
      {active.id === 'audit' && admin && <AuditSettings />}
    </div>
  </div>;
}
