import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, CheckCircle2, ChevronDown, CircleOff, Cpu, ExternalLink, Gauge, HelpCircle, LogIn, Pencil, Plus, RefreshCw, RotateCcw, ScrollText, Server, Sparkles, Terminal, Trash2, UserRound, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import { CodexAccount, type CodexAccountState } from './CodexAccount';
import { AuditSettings, PasswordDisclosure } from './SecuritySettings';
import { ServerSettings } from './ServerSettings';
import { SkillsSettings } from './SkillsSettings';
import { UsersSettings } from './UsersSettings';
import { buildAgyModelRows, type AgyModelsState, type CodexCatalogModel } from './UnifiedModelMenu';
import type { AllowedRoot, AuthUser, DefaultModelPref, Project } from '../lib/types';

const sections = [
  { id: 'accounts', label: 'Accounts', description: 'Your workspace profile and the provider accounts used by this server.', icon: UserRound, admin: false },
  { id: 'users', label: 'Users', description: 'Create accounts and control which project folders each user can access.', icon: Users, admin: true },
  { id: 'skills', label: 'Skills', description: 'Reusable instructions you can call in chat with / or @.', icon: Sparkles, admin: false },
  { id: 'server', label: 'Server', description: 'Check provider readiness, allowed folders, and temporary server caches.', icon: Server, admin: true },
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

const resetDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatWindowLabel(label: string): string {
  if (/^weekly limit remaining$/i.test(label)) return 'Weekly';
  if (/^five hour limit remaining$/i.test(label)) return '5h';
  return label.replace(/\s+limit remaining$/i, '');
}

function formatResetFull(iso: string | null): string {
  if (!iso) return '';
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return '';
  const diffMs = target - Date.now();
  const formatted = resetDateFormatter.format(new Date(target));
  if (diffMs <= 0) return `resets soon (${formatted})`;
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `resets in ${mins}m (${formatted})`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `resets in ${hours}h (${formatted})`;
  const days = Math.round(hours / 24);
  return `resets in ${days}d (${formatted})`;
}

type AgyRouting = {
  fallback: 'user' | 'workspace';
  assignments: Array<{ projectId: string; profileId: string }>;
};

function AgyAccount({ projects, onRoutingChanged }: { projects: Project[]; onRoutingChanged?: () => void }) {
  const [status, setStatus] = useState<AgyAuthStatus>();
  const [profiles, setProfiles] = useState<AgyProfile[]>([]);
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
      <button
        type="button"
        className="ui-button settings-secondary"
        disabled={busy || refreshingAllQuotas || quotaChecking !== null}
        onClick={() => void loadCachedQuotas(true)}
        title="Refresh sign-in status and quota for all sandboxes (cached automatically every 5 minutes)"
      >
        <RefreshCw size={14} /> {refreshingAllQuotas ? 'Checking…' : 'Refresh all'}
      </button>
    </div>
    {label && <p className="settings-status" role="status">{label}</p>}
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
                <button type="submit" className="ui-button settings-secondary" disabled={busy || !editingProfileName.trim()} aria-label="Save profile name" title="Save">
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
                  <button type="button" className="ui-button settings-secondary" disabled={busy || p.isActive} aria-label={`Use ${p.name} as workspace default`} title={p.isActive ? 'Already the workspace default' : 'Set as workspace default'} onClick={() => void activateProfile(p.id, p.name)}>
                    <Check size={15} aria-hidden="true" />
                  </button>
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
                    group.limits.map((limit, idx) => {
                      const tone = limit.percent === null
                        ? undefined
                        : limit.percent >= 50
                          ? 'positive'
                          : limit.percent >= 20
                            ? 'warning'
                            : 'danger';
                      const resetText = formatResetFull(limit.resetsAt);
                      return (
                        <div key={`${group.name}-${limit.label}-${idx}`} className="agy-profile-quota-line">
                          <span><strong>{group.name}</strong> ({formatWindowLabel(limit.label)})</span>
                          <span className="settings-actions">
                            <span className="settings-status" data-tone={tone}>{limit.remaining}</span>
                            {resetText && <span>{resetText}</span>}
                          </span>
                        </div>
                      );
                    }),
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

function DefaultModelCard({
  admin,
  codexConnected,
  agyCatalog,
  defaultModel,
  onDefaultModelChange,
}: {
  admin: boolean;
  codexConnected: boolean;
  agyCatalog?: AgyModelsState;
  defaultModel: DefaultModelPref | null;
  onDefaultModelChange: (next: DefaultModelPref | null) => void;
}) {
  const [agyModels, setAgyModels] = useState<AgyModelsState | undefined>(agyCatalog);
  const [codexModels, setCodexModels] = useState<CodexCatalogModel[]>([]);
  const [provider, setProvider] = useState<'acp' | 'codex'>(() => (defaultModel?.provider === 'codex' && admin ? 'codex' : 'acp'));
  const [modelId, setModelId] = useState(() => defaultModel?.modelId ?? '');
  const [reasoningId, setReasoningId] = useState(() => defaultModel?.reasoningId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (agyCatalog?.options.length) setAgyModels(agyCatalog);
  }, [agyCatalog]);

  useEffect(() => {
    let active = true;
    void api<{ models: AgyModelsState | null }>('/api/agy/models', { cache: 'no-store' })
      .then((res) => { if (active && res.models?.options.length) setAgyModels(res.models); })
      .catch(() => {});
    if (admin && codexConnected) {
      void api<{ connected: boolean; models: CodexCatalogModel[] }>('/api/codex/models', { cache: 'no-store' })
        .then((res) => { if (active && res.connected) setCodexModels(res.models); })
        .catch(() => {});
    } else {
      setCodexModels([]);
    }
    return () => { active = false; };
  }, [admin, codexConnected]);

  const agyGroups = provider === 'acp'
    ? buildAgyModelRows(agyModels ? { ...agyModels, currentId: modelId || agyModels.currentId } : undefined, 'acp')
    : [];

  const selectedAgyGroup = provider === 'acp'
    ? agyGroups.find((g) =>
        g.defaultModelId === modelId ||
        g.levels?.some((l) => l.modelId === modelId) ||
        g.subModels?.some((s) => s.defaultModelId === modelId || s.levels?.some((l) => l.modelId === modelId)),
      )
    : undefined;

  const selectedAgySub = selectedAgyGroup?.subModels?.find((s) =>
    s.defaultModelId === modelId || s.levels?.some((l) => l.modelId === modelId),
  );

  const agyLevelChoices = selectedAgySub?.levels?.length
    ? selectedAgySub.levels
    : (selectedAgyGroup?.levels ?? []);

  const codexReasoningOptions = provider === 'codex'
    ? (codexModels.find((m) => m.id === modelId)?.efforts ?? [])
    : [];

  const activeAgyLevelValue = agyLevelChoices.length
    ? (agyLevelChoices.find((l) => l.modelId === modelId && (l.reasoningId ?? '') === reasoningId)?.id
      ?? agyLevelChoices.find((l) => l.modelId === modelId)?.id
      ?? '')
    : '';

  const isSaved = Boolean(
    defaultModel &&
    defaultModel.provider === provider &&
    defaultModel.modelId === modelId.trim() &&
    (defaultModel.reasoningId ?? '') === reasoningId,
  );

  function computeLabel(trimmedModel: string): string {
    if (provider === 'codex') {
      const modelName = codexModels.find((m) => m.id === trimmedModel)?.name ?? trimmedModel;
      const reasonName = codexReasoningOptions.find((r) => r.id === reasoningId)?.name;
      return reasonName ? `${modelName} (${reasonName})` : modelName;
    }
    const rawName = agyModels?.options.find((m) => m.id === trimmedModel)?.name ?? trimmedModel;
    const reasonName = agyModels?.reasoning?.options.find((r) => r.id === reasoningId)?.name;
    return reasonName ? `${rawName} (${reasonName})` : rawName;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const trimmedModel = modelId.trim();
    if (!trimmedModel || busy || isSaved) return;
    setBusy(true); setError(''); setNotice('');
    const label = computeLabel(trimmedModel);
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
      setNotice(`Saved: ${provider === 'codex' ? 'Codex' : 'Antigravity'} · ${label}`);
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
      <header className="settings-card-heading"><Cpu size={17} /><h3 id="default-model-heading">Default model</h3></header>
      <p className="settings-status" role="status">
        {defaultModel
          ? `${defaultModel.provider === 'codex' ? 'Codex' : 'Antigravity'} · ${defaultModel.label ?? defaultModel.modelId}`
          : 'Using CLI default'}
      </p>
      {error && <p className="chat-error" role="alert">{error}</p>}
      {notice && <p className="settings-positive" role="status">{notice}</p>}
      <form className="settings-form users-form" onSubmit={(e) => void save(e)}>
        {admin && codexConnected && (
          <label>
            Provider
            <div className="users-select-wrap">
              <select
                value={provider}
                disabled={busy}
                onChange={(e) => {
                  const next = e.target.value as 'acp' | 'codex';
                  setProvider(next);
                  setModelId('');
                  setReasoningId('');
                }}
              >
                <option value="acp">Google · Antigravity</option>
                <option value="codex">OpenAI · Codex</option>
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          </label>
        )}

        <label>
          Model
          {provider === 'acp' && agyGroups.length > 0 ? (
            <div className="users-select-wrap">
              <select
                value={selectedAgyGroup?.key ?? (modelId ? '__custom__' : '')}
                disabled={busy}
                onChange={(e) => {
                  const group = agyGroups.find((g) => g.key === e.target.value);
                  if (!group) { setModelId(''); setReasoningId(''); return; }
                  const firstLevel = group.subModels?.[0]?.levels?.[0] ?? group.levels?.[0];
                  setModelId(group.defaultModelId);
                  setReasoningId(firstLevel?.reasoningId ?? '');
                }}
                required
              >
                <option value="">Select a model…</option>
                {agyGroups.map((group) => (
                  <option key={group.key} value={group.key}>{group.name}</option>
                ))}
                {modelId && !selectedAgyGroup && (
                  <option value="__custom__">{modelId}</option>
                )}
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          ) : provider === 'codex' && codexModels.length > 0 ? (
            <div className="users-select-wrap">
              <select
                value={modelId}
                disabled={busy}
                onChange={(e) => {
                  setModelId(e.target.value);
                  setReasoningId('');
                }}
                required
              >
                <option value="">Select a model…</option>
                {codexModels.map((opt) => (
                  <option key={opt.id} value={opt.id}>{opt.name}</option>
                ))}
                {modelId && !codexModels.some((o) => o.id === modelId) && (
                  <option value={modelId}>{modelId}</option>
                )}
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          ) : (
            <input
              type="text"
              placeholder={provider === 'codex' ? 'e.g. gpt-5-codex' : 'Open a chat once to load list, or enter model ID'}
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              disabled={busy}
              required
            />
          )}
        </label>

        {provider === 'acp' && selectedAgyGroup?.subModels && selectedAgyGroup.subModels.length > 0 && (
          <label>
            Planner model
            <div className="users-select-wrap">
              <select
                value={selectedAgySub?.key ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const sub = selectedAgyGroup.subModels?.find((s) => s.key === e.target.value);
                  if (!sub) return;
                  const defaultLevel = sub.levels?.find((l) => l.modelId === sub.defaultModelId) ?? sub.levels?.[0];
                  setModelId(sub.defaultModelId);
                  setReasoningId(defaultLevel?.reasoningId ?? '');
                }}
              >
                {selectedAgyGroup.subModels.map((sub) => (
                  <option key={sub.key} value={sub.key}>{sub.name}</option>
                ))}
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          </label>
        )}

        {provider === 'acp' && agyLevelChoices.length > 0 && (
          <label>
            Reasoning effort
            <div className="users-select-wrap">
              <select
                value={activeAgyLevelValue}
                disabled={busy}
                onChange={(e) => {
                  const level = agyLevelChoices.find((l) => l.id === e.target.value);
                  if (!level) return;
                  setModelId(level.modelId);
                  setReasoningId(level.reasoningId ?? '');
                }}
              >
                {agyLevelChoices.map((level) => (
                  <option key={level.id} value={level.id}>{level.label}</option>
                ))}
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          </label>
        )}

        {provider === 'codex' && codexReasoningOptions.length > 0 && (
          <label>
            Reasoning effort
            <div className="users-select-wrap">
              <select value={reasoningId} onChange={(e) => setReasoningId(e.target.value)} disabled={busy}>
                <option value="">Model default</option>
                {codexReasoningOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>{opt.name}</option>
                ))}
              </select>
              <ChevronDown size={15} className="users-select-icon" aria-hidden="true" />
            </div>
          </label>
        )}

        <div className="settings-actions default-model-actions">
          <button
            type="submit"
            className="ui-button work-primary"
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
      </form>
    </section>
  );
}

export function WorkspaceSettings({ user, roots, projects = [], codexConnected = false, agyCatalog, defaultModel = null, onDefaultModelChange, initialTab = 'accounts', onCodexChange, onSkillsChanged, onAgyRoutingChanged }: {
  user: AuthUser; roots: AllowedRoot[]; projects?: Project[]; codexConnected?: boolean; agyCatalog?: AgyModelsState; defaultModel?: DefaultModelPref | null; onDefaultModelChange?: (next: DefaultModelPref | null) => void; initialTab?: SettingsTab; onCodexChange: (state: CodexAccountState) => void; onSkillsChanged?: () => void; onAgyRoutingChanged?: () => void;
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
        <DefaultModelCard
          admin={admin}
          codexConnected={codexConnected}
          agyCatalog={agyCatalog}
          defaultModel={defaultModel}
          onDefaultModelChange={(next) => onDefaultModelChange?.(next)}
        />
        {admin && <><AgyAccount projects={projects} onRoutingChanged={onAgyRoutingChanged} /><CodexAccount onChange={onCodexChange} /></>}
      </>}
      {active.id === 'users' && admin && <UsersSettings currentUser={user} projects={projects} />}
      {active.id === 'skills' && <SkillsSettings onChanged={onSkillsChanged} />}
      {active.id === 'server' && admin && <ServerSettings roots={roots} onOpenAccounts={() => setTab('accounts')} />}
      {active.id === 'audit' && admin && <AuditSettings />}
    </div>
  </div>;
}
