import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

type CodexQuotaWindow = { label: string; usedPercent: number; remainingPercent: number; resetsAt: string | null };
type CodexQuotaBucket = { id: string; name: string; windows: CodexQuotaWindow[] };
type CodexQuotaSnapshot = {
  checkedAt: string;
  planType: string | null;
  buckets: CodexQuotaBucket[];
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
};

export function useCodexQuota(connected: boolean) {
  const [quota, setQuota] = useState<CodexQuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaError, setQuotaError] = useState('');
  const pending = useRef<AbortController | null>(null);

  const fetchQuota = useCallback(async (force = false) => {
    if (!connected || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setQuotaLoading(true);
    setQuotaError('');
    try {
      const res = await api<{ connected: boolean; quota: CodexQuotaSnapshot | null }>(
        `/api/codex/quota${force ? '?refresh=1' : ''}`,
        { cache: 'no-store', signal: controller.signal },
      );
      if (!controller.signal.aborted) setQuota(res.connected ? res.quota : null);
    } catch (err) {
      if (!controller.signal.aborted) setQuotaError(err instanceof Error ? err.message : 'Could not read Codex quota.');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setQuotaLoading(false);
      }
    }
  }, [connected]);

  useEffect(() => {
    if (!connected) {
      setQuota(null);
      setQuotaError('');
      setQuotaLoading(false);
      return;
    }
    void fetchQuota();
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchQuota();
    }, 5 * 60_000);
    return () => {
      window.clearInterval(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [connected, fetchQuota]);

  return { quota, quotaLoading, quotaError, fetchQuota };
}
