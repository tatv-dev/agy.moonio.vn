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

export function CodexUsage({ profileId, name, onClose }: { profileId: string; name: string; onClose?: () => void }) {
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
        {onClose && <button type="button" className="ui-button" aria-label="Close usage" onClick={onClose}><X size={14} /></button>}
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
          <div className="quota-actions">
            <button type="button" className="ui-button quota-refresh" title="Refresh Antigravity usage" aria-label="Refresh Antigravity usage" disabled={loading} data-refreshing={loading} onClick={() => void refresh(false, true)}>
              <RefreshCw size={14} aria-hidden="true" />
            </button>
            <button type="button" className="ui-button" title="Close" aria-label="Close" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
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
