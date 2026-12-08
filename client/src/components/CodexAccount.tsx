import { useEffect, useState } from 'react';
import { ExternalLink, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';

export type CodexAccountState = { configured: boolean; connected: boolean; account?: { email: string; plan: string | null }; pending?: boolean; device?: { url: string; code: string; expiresAt: number } };

export function CodexAccount({ onChange }: { onChange: (state: CodexAccountState) => void }) {
  const [state, setState] = useState<CodexAccountState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function update(next: CodexAccountState) { setState(next); onChange(next); }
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

  return <section className="space-y-3" aria-label="ChatGPT account">
    <h3 className="font-semibold">ChatGPT · Codex</h3>
    <p className="text-xs" style={{ color: 'var(--muted)' }}>Connect on OpenAI’s official page. AGY Control does not ask for your password or API token.</p>
    {error && <p className="chat-error" role="alert">{error}</p>}
    {!state && !error && <p role="status">Checking account…</p>}
    {state?.configured === false && <p>Codex is disabled. Configure CODEX_BIN and CODEX_OWNER on the server.</p>}
    {!!state?.connected && <div className="space-y-2"><p className="break-all">{state.account?.email}{state.account?.plan && ` · ${state.account.plan}`}</p><button type="button" className="ui-button" disabled={busy} onClick={() => void act('logout')}><LogOut size={15} /> Disconnect ChatGPT</button></div>}
    {state?.configured && !state.connected && !state.pending && <button type="button" className="ui-button" disabled={busy} onClick={() => void act('login')}><LogIn size={15} /> Connect ChatGPT</button>}
    {state?.pending && <div className="space-y-2"><p role="status">Waiting for OpenAI sign-in…</p>{state.device && <>
      <p>Enter this one-time code on the verification page. Don’t share it.</p>
      <code className="block select-all text-lg tracking-wider">{state.device.code}</code>
      <a className="ui-button" target="_blank" rel="noopener noreferrer" href={state.device.url}><ExternalLink size={15} /> Open verification page</a>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act('cancel')}>Cancel</button>
    </>}</div>}
    {error && <button type="button" className="ui-button" disabled={busy} onClick={() => void act('refresh')}><RefreshCw size={15} /> Check again</button>}
  </section>;
}
