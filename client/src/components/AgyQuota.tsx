import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, RefreshCw, X } from 'lucide-react';
import { api } from '../lib/api';

type Limit = { label: string; remaining: string; percent: number | null; resetsAt: string | null };
type Usage = { text: string; checkedAt: string; groups?: { name: string; limits: Limit[] }[]; hasOtherLines?: boolean };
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

export function AgyQuota({ revision, onClose }: { revision: number; onClose: () => void }) {
  const inFlight = useRef<AbortController>(null);
  const queued = useRef(false);
  const lastAttempt = useRef(0);
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async function run(afterTurn = false) {
    if (document.hidden) { if (afterTurn) queued.current = true; return; }
    if (inFlight.current) { if (afterTurn) queued.current = true; return; }
    queued.current = false;
    lastAttempt.current = Date.now();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setError('');
    try {
      const data = await api<Usage>('/api/system/agy-usage', { signal: controller.signal, cache: 'no-store' });
      if (!controller.signal.aborted) setUsage(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load quota.');
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setLoading(false);
        if (queued.current && !document.hidden) void run();
      }
    }
  }, []);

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
  return <section className="quota-body" aria-label="Antigravity quota" aria-busy={loading}>
    <header className="quota-heading">
      <div><h2><Gauge size={17} aria-hidden="true" /> Usage limits</h2><p>Google account connected to AGY CLI on this VPS. Models in a group can share a limit.</p></div>
      <div className="quota-actions">
        <button type="button" className="ui-button quota-refresh" title="Refresh quota" aria-label="Refresh quota" disabled={loading} onClick={() => void refresh()}><RefreshCw size={16} /></button>
        <button type="button" className="ui-button" title="Close quota" aria-label="Close quota" onClick={onClose}><X size={16} /></button>
      </div>
    </header>
    <div className="quota-meta" role="status">{loading ? 'Checking quota…' : error ? usage ? `Showing last successful check · ${formatDate(usage.checkedAt)}` : 'Quota unavailable' : usage ? `Updated ${formatDate(usage.checkedAt)}` : 'Waiting to check quota'}</div>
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
