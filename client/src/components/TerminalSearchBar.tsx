import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import type { SearchAddon } from '@xterm/addon-search';
import './TerminalWidgets.css';

interface TerminalSearchBarProps {
  open: boolean;
  searchAddon: SearchAddon | null;
  onClose: () => void;
}

export function TerminalSearchBar({ open, searchAddon, onClose }: TerminalSearchBarProps) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [found, setFound] = useState<boolean | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      searchAddon?.clearDecorations();
      setFound(null);
    }
  }, [open, searchAddon]);

  useEffect(() => {
    if (!open || !searchAddon) return;
    if (!query) {
      searchAddon.clearDecorations();
      setFound(null);
      return;
    }
    const ok = searchAddon.findNext(query, { caseSensitive, incremental: true });
    setFound(ok);
  }, [open, query, caseSensitive, searchAddon]);

  if (!open) return null;

  function findNext() {
    if (!searchAddon || !query) return;
    setFound(searchAddon.findNext(query, { caseSensitive }));
  }

  function findPrev() {
    if (!searchAddon || !query) return;
    setFound(searchAddon.findPrevious(query, { caseSensitive }));
  }

  return (
    <div
      className="term-search-bar"
      role="search"
      aria-label="Search terminal output"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder="Find in terminal…"
        aria-label="Find in terminal"
        data-not-found={found === false && Boolean(query) ? 'true' : undefined}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (event.shiftKey) findPrev();
            else findNext();
          }
        }}
      />
      <button
        type="button"
        className="term-search-toggle"
        aria-pressed={caseSensitive}
        title="Match Case"
        aria-label="Match Case"
        onClick={() => {
          setCaseSensitive((v) => !v);
          inputRef.current?.focus();
        }}
      >
        Aa
      </button>
      <button
        type="button"
        className="term-search-btn"
        disabled={!query}
        title="Previous match (Shift+Enter)"
        aria-label="Previous match"
        onClick={findPrev}
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        className="term-search-btn"
        disabled={!query}
        title="Next match (Enter)"
        aria-label="Next match"
        onClick={findNext}
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        className="term-search-btn"
        title="Close (Esc)"
        aria-label="Close search"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
}
