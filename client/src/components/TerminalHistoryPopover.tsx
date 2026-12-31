import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Trash2, X } from 'lucide-react';
import './TerminalWidgets.css';

export interface TerminalHistoryItem {
  id: number;
  command: string;
  createdAt: number;
}

interface TerminalHistoryPopoverProps {
  open: boolean;
  items: TerminalHistoryItem[];
  onInsert: (command: string, execute: boolean) => void;
  onClear: () => void;
  onClose: () => void;
}

export function TerminalHistoryPopover({
  open,
  items,
  onInsert,
  onClear,
  onClose,
}: TerminalHistoryPopoverProps) {
  const [filter, setFilter] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setFilter('');
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.command.toLowerCase().includes(q));
  }, [items, filter]);

  if (!open) return null;

  return (
    <div
      className="term-history-popover"
      role="dialog"
      aria-label="Recent terminal commands"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="term-history-head">
        <strong>Recent commands ({items.length}/30)</strong>
        <div className="term-history-head-actions">
          {items.length > 0 && (
            <button
              type="button"
              className="term-search-btn"
              title="Clear history"
              aria-label="Clear command history"
              onClick={onClear}
            >
              <Trash2 size={12} />
            </button>
          )}
          <button
            type="button"
            className="term-search-btn"
            title="Close (Esc)"
            aria-label="Close history"
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {items.length > 0 && (
        <input
          ref={inputRef}
          type="text"
          className="term-history-filter"
          placeholder="Filter history…"
          aria-label="Filter command history"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}

      {filtered.length === 0 ? (
        <p className="term-history-empty">
          {items.length === 0 ? 'No saved commands yet.' : 'No matching commands.'}
        </p>
      ) : (
        <ul className="term-history-list">
          {filtered.map((item) => (
            <li key={item.id} className="term-history-row">
              <button
                type="button"
                className="term-history-cmd"
                title={`Insert: ${item.command}`}
                onClick={() => {
                  onInsert(item.command, false);
                  onClose();
                }}
              >
                <code>{item.command}</code>
              </button>
              <button
                type="button"
                className="term-search-btn"
                title="Run command now"
                aria-label={`Run ${item.command}`}
                onClick={() => {
                  onInsert(item.command, true);
                  onClose();
                }}
              >
                <CornerDownLeft size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
