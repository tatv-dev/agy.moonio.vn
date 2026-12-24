import { Star } from 'lucide-react';

const resetDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatWindowLabel(label: string): string {
  if (/^weekly limit remaining$/i.test(label)) return 'Weekly';
  if (/^(?:five hour limit remaining|5h window)$/i.test(label)) return '5h';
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

export function ProfileQuotaLine({ name, label, percent, remaining, resetsAt }: {
  name: string; label: string; percent: number | null; remaining: string; resetsAt: string | null;
}) {
  const tone = percent === null ? undefined : percent >= 50 ? 'positive' : percent >= 20 ? 'warning' : 'danger';
  const reset = formatResetFull(resetsAt);
  return <div className="agy-profile-quota-line">
    <span><strong>{name}</strong> ({formatWindowLabel(label)})</span>
    <span className="settings-actions">
      <span className="settings-status" data-tone={tone}>{remaining}</span>
      {reset && resetsAt && <time dateTime={resetsAt} title={new Date(resetsAt).toLocaleString()}>{reset}</time>}
    </span>
  </div>;
}

export function DefaultProfileButton({ active, busy, name, onSelect }: {
  active: boolean; busy: boolean; name: string; onSelect: () => void;
}) {
  const label = active ? name + ' is the default' : 'Set ' + name + ' as default';
  return <button type="button" className="ui-button settings-secondary profile-star" disabled={active || busy}
    aria-pressed={active} aria-label={label} title={label} onClick={onSelect}>
    <Star size={15} fill={active ? 'currentColor' : 'none'} aria-hidden="true" />
  </button>;
}
