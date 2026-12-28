import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ListFilter, Search } from 'lucide-react';
import { AuditCalendar } from './AuditCalendar';

function Picker({ label, text, icon, active, width, children }: {
  label: string; text: string; icon?: ReactNode; active?: boolean; width: number;
  children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const node = popup.current!;
    const anchor = trigger.current!;
    function position() {
      const box = anchor.getBoundingClientRect();
      const w = window.innerWidth, h = window.innerHeight;
      const above = box.top - node.offsetHeight - 6;
      const y = box.bottom + 6 + node.offsetHeight <= h - 8 ? box.bottom + 6 : above;
      node.style.left = `${Math.max(8, Math.min(box.left, w - node.offsetWidth - 8))}px`;
      node.style.top = `${y < 8 ? Math.max(8, (h - node.offsetHeight) / 2) : y}px`;
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    (node.querySelector<HTMLElement>('input[type="search"], button[aria-pressed="true"], button') ?? node).focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);
  return <>
    <button type="button" ref={trigger} popoverTarget={id} className="audit-field" data-active={active} aria-label={`${label}: ${text}`} title={text}>
      {icon}<span>{text}</span><ChevronDown size={14} />
    </button>
    <div ref={popup} id={id} popover="auto" role="dialog" aria-label={label} className="audit-popup" style={{ width }}
      onToggle={e => setOpen(e.currentTarget.matches(':popover-open'))}>
      {open && children(() => { popup.current?.hidePopover(); trigger.current?.focus({ preventScroll: true }); })}
    </div>
  </>;
}

function ActionOptions({ actions, value, select }: { actions: string[]; value: string; select: (name: string) => void }) {
  const [term, setTerm] = useState('');
  const matches = actions.filter(item => item.toLowerCase().includes(term.trim().toLowerCase()));
  return <div className="audit-options">
    <label className="audit-search"><Search size={15} /><input type="search" aria-label="Search actions" placeholder="Find an action" value={term} onChange={e => setTerm(e.target.value)} /></label>
    {['', ...matches].map(item => <button type="button" key={item} aria-pressed={item === value} onClick={() => select(item)}>
      {item || 'All actions'}{item === value && <Check size={15} />}
    </button>)}
    {!matches.length && term && <p>No matching actions</p>}
  </div>;
}

const displayDate = (iso: string) => iso.split('-').reverse().join('/');
export function AuditFilters({ action, actions, from, to, change }: {
  action: string; actions: string[]; from: string; to: string; change: (values: { action?: string; from?: string; to?: string }) => void;
}) {
  const dates = [from, to !== from ? to : ''].filter(Boolean).map(displayDate).join(' – ');
  return <>
    <Picker label="Filter by action" text={action || 'All actions'} active={!!action} width={260} icon={<ListFilter size={15} />}>
      {close => <ActionOptions actions={actions} value={action} select={name => { change({ action: name }); close(); }} />}
    </Picker>
    <Picker label="Filter by date" text={dates || 'All dates'} active={!!dates} width={340} icon={<CalendarDays size={15} />}>
      {close => <AuditCalendar from={from} to={to} onCancel={close} onApply={(start, end) => { change({ from: start, to: end }); close(); }} />}
    </Picker>
  </>;
}

function pageWindow(page: number, pages: number) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 0, pages];
  if (page >= pages - 3) return [1, 0, pages - 4, pages - 3, pages - 2, pages - 1, pages];
  return [1, 0, page - 1, page, page + 1, 0, pages];
}

export function AuditPages({ page, pages, size, onSize, go }: {
  page: number; pages: number; size: number; onSize: (size: number) => void; go: (n: number) => void;
}) {
  return <div className="audit-pages">
    <Picker label="Events per page" text={`${size} / page`} width={124}>
      {close => <div className="audit-options">{[25, 50, 100].map(n => <button type="button" key={n} aria-pressed={size === n} onClick={() => { onSize(n); close(); }}>{n} / page{size === n && <Check size={14} />}</button>)}</div>}
    </Picker>
    <nav aria-label="Audit pages">
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeft size={15} /></button>
      {pageWindow(page, pages).map((n, i) => n ? <button type="button" key={n} aria-current={page === n ? 'page' : undefined} onClick={() => go(n)}>{n}</button> : <span key={`gap-${i}`}>…</span>)}
      <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => go(page + 1)}><ChevronRight size={15} /></button>
    </nav>
  </div>;
}
