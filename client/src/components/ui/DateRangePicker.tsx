import { useState, type ReactNode } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { PopoverPicker } from './PopoverPicker';
import './DateRangePicker.css';

export interface DateRangeCalendarProps {
  from: string;
  to: string;
  onApply: (from: string, to: string) => void;
  onCancel: () => void;
}

export interface DateRangePickerProps {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  label?: string;
  placeholder?: string;
  width?: number;
  icon?: ReactNode;
  className?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const display = (value: string) => value.split('-').reverse().join('/');
const local = (value: string) => new Date(`${value}T12:00:00`);

function parseDate(text: string) {
  if (!/^\d{2}\/\d{2}\/[1-9]\d{3}$/.test(text)) return '';
  const value = text.split('/').reverse().join('-');
  return iso(local(value)) === value ? value : '';
}

function mask(text: string) {
  return text.replace(/\D/g, '').slice(0, 8).replace(/^(\d\d)(\d)/, '$1/$2').replace(/^(\d\d\/\d\d)(\d)/, '$1/$2');
}

function shortcuts(now: Date): [string, string, string][] {
  const y = now.getFullYear(), m = now.getMonth();
  const today = iso(now), yesterday = iso(new Date(y, m, now.getDate() - 1));
  return [
    ['Today', today, today], ['Yesterday', yesterday, yesterday],
    ['This month', iso(new Date(y, m, 1)), iso(new Date(y, m + 1, 0))],
    ['Last month', iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))],
    ['This year', `${y}-01-01`, `${y}-12-31`], ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`],
  ];
}

export function DateRangeCalendar({ from, to, onApply, onCancel }: DateRangeCalendarProps) {
  const now = new Date();
  const [range, setRange] = useState(from !== to);
  const [start, setStart] = useState(display(from));
  const [end, setEnd] = useState(display(to));
  const [view, setView] = useState(() => from || to ? local(from || to) : new Date());
  const [yearPage, setYearPage] = useState<number | null>(null);
  const year = view.getFullYear(), month = view.getMonth();
  const offset = new Date(year, month, 1).getDay();
  const first = parseDate(start), last = range ? parseDate(end) : first;
  const reversed = last && last < first;
  const valid = first && last && !reversed;
  const error = (start.length === 10 && !first) || (range && end.length === 10 && !last)
    ? 'Enter a valid date (dd/MM/yyyy).' : reversed ? 'End date must not precede start date.' : '';

  function navigate(step: number) {
    if (yearPage !== null) setYearPage(yearPage + step * 18);
    else setView(new Date(year, month + step, 1));
  }

  function pick(value: string) {
    if (!range || !first || end) {
      setStart(display(value));
      setEnd('');
    } else {
      setStart(display(value < first ? value : first));
      setEnd(display(value < first ? first : value));
    }
    setView(local(value));
  }

  function field(label: string, value: string, change: (text: string) => void) {
    return (
      <input
        aria-label={label}
        inputMode="numeric"
        placeholder="dd/MM/yyyy"
        value={value}
        aria-invalid={value.length === 10 && !parseDate(value)}
        onChange={event => {
          const text = mask(event.target.value);
          change(text);
          const date = parseDate(text);
          if (date) { setView(local(date)); setYearPage(null); }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (valid) onApply(first, last);
          }
        }}
      />
    );
  }

  return (
    <div className="ui-date-calendar">
      <div className="ac-modes">
        <button type="button" aria-pressed={!range} onClick={() => { setRange(false); setEnd(''); }}>Single date</button>
        <button type="button" aria-pressed={range} onClick={() => setRange(true)}>Date range</button>
      </div>
      <div className="ac-header">
        <button type="button" aria-expanded={yearPage !== null} onClick={() => setYearPage(yearPage === null ? year - 6 : null)}>
          {yearPage === null ? view.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : `${yearPage} – ${yearPage + 17}`}
          <ChevronDown size={15} />
        </button>
        <button type="button" aria-label={yearPage === null ? 'Previous month' : 'Previous years'} onClick={() => navigate(-1)}><ChevronLeft size={17} /></button>
        <button type="button" aria-label={yearPage === null ? 'Next month' : 'Next years'} onClick={() => navigate(1)}><ChevronRight size={17} /></button>
      </div>
      {yearPage !== null ? (
        <div className="ac-years">
          {Array.from({ length: 18 }, (_, i) => yearPage + i).map(y => (
            <button key={y} type="button" aria-pressed={year === y} onClick={() => {
              setView(new Date(y, month, 1)); setYearPage(null);
            }}>{y}</button>
          ))}
        </div>
      ) : (
        <div className="ac-days">
          {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => <span key={day}>{day}</span>)}
          {Array.from({ length: 42 }, (_, i) => {
            const day = new Date(year, month, i - offset + 1);
            const date = iso(day);
            return (
              <button
                type="button"
                key={date}
                aria-label={display(date)}
                aria-current={date === iso(now) ? 'date' : undefined}
                aria-pressed={date === first || date === last}
                data-outside={day.getMonth() !== month}
                data-between={!!valid && first < date && date < last}
                onClick={() => pick(date)}
              >
                {day.getDate()}
              </button>
            );
          })}
        </div>
      )}
      <div className="ac-inputs">
        {field(range ? 'From' : 'Date', start, setStart)}
        {range && <><span>to</span>{field('To', end, setEnd)}</>}
      </div>
      {error && <div className="ac-error" role="alert">{error}</div>}
      <div className="ac-presets">
        {shortcuts(now).map(([label, a, b]) => (
          <button key={label} type="button" onClick={() => {
            setRange(a !== b); setStart(display(a)); setEnd(display(b)); setView(local(a)); setYearPage(null);
          }}>{label}</button>
        ))}
      </div>
      <div className="ac-actions">
        <button type="button" onClick={() => onApply('', '')}>Clear</button>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" disabled={!valid} onClick={() => onApply(first, last)}>Apply</button>
      </div>
    </div>
  );
}

export function DateRangePicker({
  from,
  to,
  onChange,
  label = 'Filter by date',
  placeholder = 'All dates',
  width = 340,
  icon = <CalendarDays size={15} />,
  className,
}: DateRangePickerProps) {
  const dates = [from, to !== from ? to : ''].filter(Boolean).map(display).join(' – ');
  return (
    <PopoverPicker
      label={label}
      text={dates || placeholder}
      active={Boolean(dates)}
      width={width}
      icon={icon}
      className={className}
    >
      {close => (
        <DateRangeCalendar
          from={from}
          to={to}
          onCancel={close}
          onApply={(start, end) => {
            onChange(start, end);
            close();
          }}
        />
      )}
    </PopoverPicker>
  );
}
