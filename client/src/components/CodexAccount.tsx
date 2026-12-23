import { useEffect, useState } from 'react';
import { Bot, ExternalLink, Gauge, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';

export type CodexAccountState = { configured: boolean; connected: boolean; account?: { email: string; plan: string | null }; pending?: boolean; device?: { url: string; code: string; expiresAt: number } };

type CodexQuotaWindow = { label: string; usedPercent: number; remainingPercent: number; resetsAt: string | null };
type CodexQuotaBucket = { id: string; name: string; windows: CodexQuotaWindow[] };
type CodexQuotaSnapshot = {
  checkedAt: string;
  planType: string | null;
  buckets: CodexQuotaBucket[];
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
};

export function CodexAccount({ onChange }: { onChange: (state: CodexAccountState) => void }) {
  const [state, setState] = useState<CodexAccountState>();
  const [quota, setQuota] = useState<CodexQuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaError, setQuotaError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function update(next: CodexAccountState) { setState(next); onChange(next); }

  async function fetchQuota(force = false) {
    if (quotaLoading) return;
    setQuotaLoading(true);
    setQuotaError('');
    try {
      const res = await api<{ connected: boolean; quota: CodexQuotaSnapshot | null }>(
        `/api/codex/quota${force ? '?refresh=1' : ''}`,
        { cache: 'no-store' },
      );
      setQuota(res.connected ? res.quota : null);
    } catch (err) {
      setQuotaError(err instanceof Error ? err.message : 'Could not read Codex quota.');
    } finally {
      setQuotaLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try { const next = await api<CodexAccountState>('/api/codex/account', { cache: 'no-store', signal: controller.signal }); if (!controller.signal.aborted) update(next); }
      catch (err) { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not read Codex account.'); }
    }
    if (!busy && (state === undefined || state.pending)) {
      void read();
      const timer = state?.pending ? setInterval(() => void read(), 3500) : undefined;
      return () => { controller.abort(); clearInterval(timer); };
    }
    return () => controller.abort();
  }, [busy, state?.pending, state === undefined]);

  useEffect(() => {
    if (state?.connected) void fetchQuota(false);
    else setQuota(null);
  }, [state?.connected]);

  async function act(kind: 'login' | 'cancel' | 'logout' | 'refresh') {
    setBusy(true); setError('');
    try {
      if (kind === 'login') update(await api<CodexAccountState>('/api/codex/login', { method: 'POST' }));
      else {
        if (kind !== 'refresh') await api(kind === 'logout' ? '/api/codex/account' : '/api/codex/login', { method: 'DELETE' });
        update(await api<CodexAccountState>('/api/codex/account', { cache: 'no-store' }));
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Codex account request failed.'); }
    finally { setBusy(false); }
  }

  return <section className="settings-card" aria-labelledby="codex-account-heading">
    <div className="settings-card-toolbar">
      <header className="settings-card-heading"><Bot size={17} /><h3 id="codex-account-heading">ChatGPT · Codex</h3></header>
      {state?.connected && (
        <button type="button" className="ui-button settings-secondary" disabled={busy || quotaLoading} onClick={() => void fetchQuota(true)}>
          <Gauge size={14} /> {quotaLoading ? 'Checking…' : 'Refresh quota'}
        </button>
      )}
    </div>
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
                    {w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}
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
      <div className="settings-actions">
        <button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => void act('logout')}><LogOut size={15} /> Disconnect ChatGPT</button>
      </div>
    </>}
    {state?.configured && !state.connected && !state.pending && <div className="settings-actions"><button type="button" className="ui-button settings-secondary" disabled={busy} onClick={() => void act('login')}><LogIn size={15} /> Connect ChatGPT</button></div>}
    {state?.pending && <div className="space-y-2"><p role="status">Waiting for OpenAI sign-in…</p>{state.device && <>
      <p>Enter this one-time code on the verification page. Don’t share it.</p>
      <code className="block select-all text-lg tracking-wider">{state.device.code}</code>
      <a className="ui-button" target="_blank" rel="noopener noreferrer" href={state.device.url}><ExternalLink size={15} /> Open verification page</a>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act('cancel')}>Cancel</button>
    </>}</div>}
    {error && <button type="button" className="ui-button" disabled={busy} onClick={() => void act('refresh')}><RefreshCw size={15} /> Check again</button>}
  </section>;
}
