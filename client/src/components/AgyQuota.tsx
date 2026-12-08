import { useEffect, useRef, useState } from 'react';
import { Gauge, RefreshCw, X } from 'lucide-react';
import { api } from '../lib/api';

type Usage = { text: string; checkedAt: string };

export function AgyQuota() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const inFlight = useRef<AbortController>(null);
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => () => inFlight.current?.abort(), []);

  async function refresh() {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setError('');
    setUsage(undefined);
    try {
      const data = await api<Usage>('/api/system/agy-usage', { signal: controller.signal, cache: 'no-store' });
      if (!controller.signal.aborted) setUsage(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load quota.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <>
    <button ref={trigger} type="button" className="ui-button composer-quota" aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      void refresh();
    }}><Gauge size={15} /> Quota</button>
    <dialog ref={dialog} className="quota-dialog" aria-labelledby="agy-quota-title" onClose={() => {
      inFlight.current?.abort();
      trigger.current?.focus();
    }}>
      <header className="quota-header">
        <h2 id="agy-quota-title"><Gauge size={17} /> Antigravity quota</h2>
        <button type="button" className="ui-button" aria-label="Close quota" onClick={() => dialog.current?.close()}><X size={17} /></button>
      </header>
      <div className="quota-body">
        <p>Usage for the Google account currently signed in to AGY CLI on the VPS. Models in the same group can share a limit.</p>
        {loading && <p role="status">Checking remaining quota…</p>}
        {error && <p className="chat-error" role="alert">{error}</p>}
        {usage && <><pre tabIndex={0} aria-label="Remaining quota and reset times">{usage.text}</pre><p>Checked at {new Date(usage.checkedAt).toLocaleTimeString()}</p></>}
      </div>
      <footer className="quota-actions"><button type="button" className="ui-button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={15} /> Refresh</button></footer>
    </dialog>
  </>;
}
