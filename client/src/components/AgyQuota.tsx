import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api';

type Usage = { text: string; checkedAt: string };

export function AgyQuota() {
  const inFlight = useRef<AbortController>(null);
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, []);

  async function refresh() {
    inFlight.current?.abort();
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
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <section className="quota-body" aria-label="Antigravity quota" aria-busy={loading}>
    <p>Usage for the Google account signed in to AGY CLI on the VPS. Models in the same group can share a limit.</p>
    {loading && <p role="status">Checking remaining quota…</p>}
    {error && <p className="chat-error" role="alert">{error}</p>}
    {usage && <><pre tabIndex={0} aria-label="Remaining quota and reset times">{usage.text}</pre><small>Checked at {new Date(usage.checkedAt).toLocaleTimeString()}</small></>}
    <button type="button" className="ui-button quota-refresh" disabled={loading} onClick={() => void refresh()}><RefreshCw size={15} /> Refresh quota</button>
  </section>;
}
