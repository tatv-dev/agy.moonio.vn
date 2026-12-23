import { useEffect, useState } from 'react';
import { Database, RefreshCw, Server, Trash2 } from 'lucide-react';
import { api } from '../lib/api';

type RuntimeCheck = { runAs?: string; id: 'agy' | 'codex'; cli: 'available' | 'unavailable' | 'unknown'; auth: 'signed_in' | 'signed_out' | 'unknown'; detail: string };
type RuntimeStatus = { checkedAt: number | string; runtimes: RuntimeCheck[] };
type CacheStatus = { caches: { id: string; label: string; entries: number }[] };
const runtimeLabel = { agy: 'Antigravity · AGY', codex: 'OpenAI · Codex' };
const cliLabel = { available: 'Runnable', unavailable: 'Unavailable', unknown: 'Not verified' };
const authLabel = { signed_in: 'Signed in', signed_out: 'Not signed in', unknown: 'Not verified' };
const message = (err: unknown, fallback: string) => err instanceof Error ? err.message : fallback;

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
