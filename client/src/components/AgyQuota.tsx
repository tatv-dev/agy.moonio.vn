import { useCodexQuota } from './useCodexQuota';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Gauge, RefreshCw, X } from 'lucide-react';
import { api } from '../lib/api';

type Limit = { label: string; remaining: string; percent: number | null; resetsAt: string | null };
export type AgyQuotaUsage = { text: string; checkedAt: string; profileId?: string; profileName?: string; groups?: { name: string; limits: Limit[] }[]; hasOtherLines?: boolean };
const INTERVAL = 5 * 60_000;
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatter.format(date) : 'Unavailable';
}

function windowLabel(label: string) {
  if (/^weekly limit remaining$/i.test(label)) return 'Weekly';
  if (/^five hour limit remaining$/i.test(label)) return '5-hour window';
  return label.replace(/\s+limit remaining$/i, '');
}

function formatRelativeReset(iso: string) {
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return 'Reset time unknown';
  const diffMs = target - Date.now();
  if (diffMs <= 0) return 'Resets soon';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `Resets in ${hours}h`;
  const days = Math.round(hours / 24);
  return `Resets in ${days}d`;
}

function QuotaRing({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 7;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  const tone = clamped >= 50 ? 'var(--success)' : clamped >= 20 ? 'var(--warning)' : 'var(--danger)';
  return (
    <svg className="quota-ring" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="2.5" />
      <circle
        cx="10"
        cy="10"
        r={r}
        fill="none"
        stroke={tone}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 10 10)"
      />
    </svg>
  );
}

function QuotaGroups({ groups }: { groups: NonNullable<AgyQuotaUsage['groups']> }) {
  return groups.map(group => (
    <div className="quota-compact-group" key={group.name}>
      <h3>{group.name}</h3>
      <ul>
        {group.limits.map((limit, index) => (
          <li className="quota-compact-row" key={`${limit.label}-${index}`}>
            <div className="quota-compact-info">
              <span>{windowLabel(limit.label)}</span>
              <small>
                {limit.resetsAt ? `${formatRelativeReset(limit.resetsAt)} · ${formatDate(limit.resetsAt)}` : 'Reset time not reported'}
              </small>
            </div>
            <div className="quota-compact-value">
              <strong>{limit.remaining} left</strong>
              {limit.percent !== null && <QuotaRing percent={limit.percent} />}
            </div>
          </li>
        ))}
      </ul>
    </div>
  ));
}

export function CodexUsage({ profileId, name }: { profileId: string; name: string }) {
  const { quota, quotaLoading, quotaError, fetchQuota } = useCodexQuota(true, profileId);
  const groups = (quota?.buckets ?? []).filter(bucket => bucket.windows.length).map(bucket => ({
    name: bucket.name,
    limits: bucket.windows.map(({ label, remainingPercent, resetsAt }) => ({
      label, remaining: remainingPercent + '%', percent: remainingPercent, resetsAt,
    })),
  }));
  const credits = quota?.credits;
  return (
    <section className="quota-body quota-embedded" aria-label="ChatGPT usage" aria-busy={quotaLoading}>
      <header className="composer-menu-header">
        <strong>Codex · {name}</strong>
        <button type="button" className="ui-button quota-refresh" title="Refresh ChatGPT usage" aria-label="Refresh ChatGPT usage" disabled={quotaLoading} data-refreshing={quotaLoading} onClick={() => void fetchQuota(true)}>
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>
      {quotaError && <p className="chat-error" role="alert">{quotaError}</p>}
      {!groups.length && !quotaError && <p className="quota-meta" role="status">{quotaLoading ? 'Checking usage…' : 'No quota limits reported'}</p>}
      <QuotaGroups groups={groups} />
      {credits && <div className="quota-compact-row">Credits <strong>{credits.unlimited ? 'Unlimited' : credits.balance ?? (credits.hasCredits ? 'Available' : 'None')}</strong></div>}
      {quota && <div className="quota-meta" role="status">Updated {formatDate(quota.checkedAt)}</div>}
    </section>
  );
}

export function AgyQuota({ revision, usage, onUsage, onClose, embedded, onBack, projectId, sessionId }: {
  revision: number;
  usage: AgyQuotaUsage | undefined;
  onUsage: (usage: AgyQuotaUsage) => void;
  onClose: () => void;
  embedded?: boolean;
  onBack?: () => void;
  projectId?: string;
  sessionId?: string;
}) {
  const inFlight = useRef<AbortController>(null);
  const queued = useRef(false);
  const lastAttempt = useRef(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async function run(afterTurn = false, force = false) {
    if (document.hidden) { if (afterTurn) queued.current = true; return; }
    if (inFlight.current) { if (afterTurn) queued.current = true; return; }
    queued.current = false;
    lastAttempt.current = Date.now();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (sessionId) params.set('sessionId', sessionId);
      if (projectId) params.set('projectId', projectId);
      if (force) params.set('refresh', '1');
      const qs = params.toString();
      const data = await api<AgyQuotaUsage>(`/api/system/agy-usage${qs ? `?${qs}` : ''}`, { signal: controller.signal, cache: 'no-store' });
      if (!controller.signal.aborted) onUsage(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load quota.');
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setLoading(false);
        if (queued.current && !document.hidden) void run();
      }
    }
  }, [onUsage, projectId, sessionId]);

  useEffect(() => {
    const check = () => {
      if (!document.hidden && (queued.current || Date.now() - lastAttempt.current >= INTERVAL)) void refresh();
    };
    const timer = window.setInterval(() => void refresh(), INTERVAL);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      inFlight.current?.abort();
      inFlight.current = null;
      queued.current = false;
      lastAttempt.current = 0;
    };
  }, [refresh]);

  const previousRevision = useRef(revision);
  useEffect(() => {
    const afterTurn = previousRevision.current !== revision;
    previousRevision.current = revision;
    // Opening the panel loads immediately. In-flight checks coalesce into one follow-up after a turn.
    if (afterTurn || !lastAttempt.current) void refresh(afterTurn);
  }, [revision, refresh]);

  const groups = usage?.groups ?? [];
  const checked = usage ? formatDate(usage.checkedAt) : '';
  const status = loading
    ? usage ? `Showing last check · ${checked} · Refreshing…` : 'Checking quota…'
    : error ? usage ? `Showing last successful check · ${checked}` : 'Quota unavailable'
    : usage ? `Updated ${checked}` : 'Waiting to check quota';
  if (embedded) {
    return (
      <section className="quota-body quota-embedded" aria-label="Antigravity usage" aria-busy={loading}>
        <header className="composer-menu-header">
          {onBack && (
            <button type="button" className="ui-button composer-menu-icon" aria-label="Back to models" onClick={onBack}>
              <ArrowLeft size={15} />
            </button>
          )}
          <strong>Antigravity{usage?.profileName ? ` · ${usage.profileName}` : ''}</strong>
          <button type="button" className="ui-button quota-refresh" title="Refresh Antigravity usage" aria-label="Refresh Antigravity usage" disabled={loading} data-refreshing={loading} onClick={() => void refresh(false, true)}>
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </header>
        {error && <p className="chat-error" role="alert">{error}</p>}
        {!usage && !error && <p className="quota-meta" role="status">{loading ? 'Checking usage…' : 'Waiting to check usage'}</p>}
        <QuotaGroups groups={groups} />
        {usage && (!groups.length || usage.hasOtherLines) && (
          <details className="quota-raw" open={!groups.length}><summary>CLI output</summary><pre tabIndex={0}>{usage.text}</pre></details>
        )}
        <div className="quota-meta" role="status">{status}</div>
      </section>
    );
  }
  return <section className="quota-body" aria-label="Antigravity quota">
    <header className="quota-heading">
      <div><h2><Gauge size={17} aria-hidden="true" /> Usage limits</h2><p>Google account connected to AGY CLI on this VPS. Models in a group can share a limit.</p></div>
      <div className="quota-actions">
        <button type="button" className="ui-button quota-refresh" title="Refresh quota" aria-label="Refresh quota" disabled={loading} data-refreshing={loading} onClick={() => void refresh(false, true)}><RefreshCw size={16} aria-hidden="true" /></button>
        <button type="button" className="ui-button" title="Close quota" aria-label="Close quota" onClick={onClose}><X size={16} /></button>
      </div>
    </header>
    <div className="quota-meta" role="status">{status}</div>
    {error && <p className="chat-error" role="alert">{error}</p>}
    {groups.map(group => <article className="quota-group" key={group.name}>
      <h3>{group.name}</h3>
      <ul>{group.limits.map((limit, index) => <li key={`${limit.label}-${index}`}>
        <div className="quota-limit-heading"><span>{windowLabel(limit.label)}</span><strong>{limit.remaining} <small>left</small></strong></div>
        {limit.percent !== null && <meter min={0} max={100} value={limit.percent} aria-label={`${group.name} · ${windowLabel(limit.label)} remaining`} />}
        <p>{limit.resetsAt ? <>Resets <time dateTime={limit.resetsAt} title={limit.resetsAt}>{formatDate(limit.resetsAt)}</time></> : 'Reset time not reported'}</p>
      </li>)}</ul>
    </article>)}
    {usage && (!groups.length || usage.hasOtherLines) && <details className="quota-raw" open={!groups.length}><summary>CLI output</summary><pre tabIndex={0}>{usage.text}</pre></details>}
    <small className="quota-footnote">Refreshes after an Antigravity turn and every 5 minutes while this panel is open and the tab is visible.</small>
  </section>;
}

function shortWindowName(label: string): string {
  if (/^weekly/i.test(label)) return 'Wk';
  if (/^five hour/i.test(label) || /5-hour/i.test(label)) return '5h';
  return label.replace(/\s+limit remaining$/i, '').slice(0, 8);
}

export function ComposerUsagePill({
  provider,
  canViewQuota,
  revision,
  usage,
  onUsage,
  projectId,
  sessionId,
  codexProfile,
}: {
  provider: 'acp' | 'codex';
  canViewQuota: boolean;
  revision: number;
  usage: AgyQuotaUsage | undefined;
  onUsage: (usage: AgyQuotaUsage) => void;
  projectId?: string;
  sessionId?: string;
  codexProfile?: { id: string; name: string; connected: boolean };
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  const lastFetch = useRef(0);

  const isCodex = provider === 'codex';
  const codexEnabled = isCodex && Boolean(codexProfile?.connected);
  const { quota: codexQuota } = useCodexQuota(codexEnabled, codexProfile?.id);

  const fetchAgyCached = useCallback(async () => {
    if (isCodex || !canViewQuota || document.hidden || inFlight.current) return;
    lastFetch.current = Date.now();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const params = new URLSearchParams();
      if (sessionId) params.set('sessionId', sessionId);
      if (projectId) params.set('projectId', projectId);
      const qs = params.toString();
      const data = await api<AgyQuotaUsage>(`/api/system/agy-usage${qs ? `?${qs}` : ''}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!controller.signal.aborted) onUsage(data);
    } catch {
      // Keep last cached usage quietly
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [isCodex, canViewQuota, sessionId, projectId, onUsage]);

  useEffect(() => {
    if (isCodex || !canViewQuota) return;
    void fetchAgyCached();
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchAgyCached();
    }, INTERVAL);
    const onVisible = () => {
      if (!document.hidden && Date.now() - lastFetch.current >= INTERVAL) {
        void fetchAgyCached();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [isCodex, canViewQuota, revision, fetchAgyCached]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if ((isCodex && !codexEnabled) || (!isCodex && !canViewQuota)) {
    return null;
  }

  const agyLimits = (usage?.groups ?? []).flatMap((g) =>
    g.limits.map((l) => ({
      group: g.name,
      label: windowLabel(l.label),
      short: shortWindowName(l.label),
      remaining: l.remaining,
      percent: l.percent,
    })),
  );
  const codexLimits = (codexQuota?.buckets ?? []).flatMap((b) =>
    b.windows.map((w) => ({
      group: b.name,
      label: windowLabel(w.label),
      short: shortWindowName(w.label),
      remaining: `${w.remainingPercent}%`,
      percent: w.remainingPercent,
    })),
  );

  const limits = isCodex ? codexLimits : agyLimits;
  const numericPercents = limits.map((l) => l.percent).filter((p): p is number => p !== null);
  const minPercent = numericPercents.length > 0 ? Math.min(...numericPercents) : null;
  const tone = minPercent === null ? 'ok' : minPercent < 20 ? 'critical' : minPercent < 50 ? 'warn' : 'ok';

  const summaryChips = limits.slice(0, 2).map((l) => `${l.short} ${l.remaining}`);
  const checkedAt = isCodex ? codexQuota?.checkedAt : usage?.checkedAt;
  const tooltip = limits.length > 0
    ? `${limits.map((l) => `${l.group} (${l.label}): ${l.remaining}`).join('\n')}${checkedAt ? `\nUpdated ${formatDate(checkedAt)}` : ''}`
    : checkedAt
      ? `Quota cached · Updated ${formatDate(checkedAt)}`
      : 'Click to view cached usage quota';

  return (
    <div className="usage-pill-wrap" ref={rootRef}>
      <button
        type="button"
        className="usage-pill"
        data-tone={tone}
        aria-expanded={open}
        aria-label="View cached usage quota"
        title={tooltip}
        onClick={() => setOpen((v) => !v)}
      >
        <Gauge size={12} aria-hidden="true" />
        <span className="usage-pill-label">Usage</span>
        {summaryChips.length > 0 ? (
          <span className="usage-pill-val">
            <span className="usage-pill-primary">{minPercent !== null ? `${minPercent}%` : limits[0].remaining}</span>
            <span className="usage-pill-detail">{summaryChips.join(' · ')}</span>
          </span>
        ) : (
          <span className="usage-pill-val">{checkedAt ? 'Ready' : '…'}</span>
        )}
      </button>
      {open && (
        <div className="usage-popover" role="dialog" aria-label="Usage quota details">
          {isCodex && codexProfile ? (
            <CodexUsage profileId={codexProfile.id} name={codexProfile.name} />
          ) : (
            <AgyQuota
              embedded
              revision={revision}
              usage={usage}
              onUsage={onUsage}
              onClose={() => setOpen(false)}
              projectId={projectId}
              sessionId={sessionId}
            />
          )}
        </div>
      )}
    </div>
  );
}
