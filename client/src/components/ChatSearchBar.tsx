import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import './ChatSearchBar.css';

interface ChatSearchBarProps {
  open: boolean;
  containerRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}

const HIGHLIGHT_ALL = 'agy-chat-search-all';
const HIGHLIGHT_ACTIVE = 'agy-chat-search-active';

type HighlightRegistry = Map<string, { clear?: () => void }>;
type HighlightCtor = new (...ranges: AbstractRange[]) => unknown;

function getCssHighlights(): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = (window as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (window as unknown as { Highlight?: HighlightCtor }).Highlight;
  if (!css?.highlights || typeof Highlight !== 'function') return null;
  return { registry: css.highlights, Highlight };
}

function clearHighlights() {
  const api = getCssHighlights();
  if (!api) return;
  api.registry.delete(HIGHLIGHT_ALL);
  api.registry.delete(HIGHLIGHT_ACTIVE);
}

function collectMatches(root: HTMLElement, query: string): Range[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return NodeFilter.FILTER_REJECT;
      if (parent.closest('.chat-search-bar')) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.length > 0
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    const text = current.nodeValue ?? '';
    const lower = text.toLowerCase();
    let idx = 0;
    while (idx <= lower.length - needle.length) {
      const hit = lower.indexOf(needle, idx);
      if (hit === -1) break;
      const range = document.createRange();
      range.setStart(current, hit);
      range.setEnd(current, hit + needle.length);
      ranges.push(range);
      idx = hit + Math.max(1, needle.length);
      if (ranges.length >= 500) return ranges;
    }
    current = walker.nextNode();
  }
  return ranges;
}

export function ChatSearchBar({ open, containerRef, onClose }: ChatSearchBarProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [matchCount, setMatchCount] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rangesRef = useRef<Range[]>([]);

  const applyHighlight = useCallback((ranges: Range[], index: number, scrollToMatch: boolean) => {
    const api = getCssHighlights();
    const active = ranges[index];
    if (api) {
      if (ranges.length > 0) {
        api.registry.set(HIGHLIGHT_ALL, new api.Highlight(...ranges) as { clear?: () => void });
      } else {
        api.registry.delete(HIGHLIGHT_ALL);
      }
      if (active) {
        api.registry.set(HIGHLIGHT_ACTIVE, new api.Highlight(active) as { clear?: () => void });
      } else {
        api.registry.delete(HIGHLIGHT_ACTIVE);
      }
    }
    if (scrollToMatch && active) {
      const el = active.startContainer.parentElement;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      rangesRef.current = [];
      setMatchCount(0);
      setActiveIndex(0);
      clearHighlights();
    }
  }, [open]);

  useEffect(() => () => clearHighlights(), []);

  useEffect(() => {
    if (!open || !containerRef.current) return;
    if (!query.trim()) {
      rangesRef.current = [];
      setMatchCount(0);
      setActiveIndex(0);
      clearHighlights();
      return;
    }
    const ranges = collectMatches(containerRef.current, query.trim());
    rangesRef.current = ranges;
    setMatchCount(ranges.length);
    const nextIdx = ranges.length > 0 ? 0 : 0;
    setActiveIndex(nextIdx);
    applyHighlight(ranges, nextIdx, ranges.length > 0);
  }, [open, query, containerRef, applyHighlight]);

  if (!open) return null;

  function step(delta: number) {
    const ranges = rangesRef.current;
    if (ranges.length === 0) return;
    const next = (activeIndex + delta + ranges.length) % ranges.length;
    setActiveIndex(next);
    applyHighlight(ranges, next, true);
  }

  return (
    <div
      className="chat-search-bar"
      role="search"
      aria-label="Search in conversation"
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
        placeholder="Find in chat…"
        aria-label="Find in chat"
        data-not-found={query.trim() && matchCount === 0 ? 'true' : undefined}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      />
      {query.trim() && (
        <span className="chat-search-count">
          {matchCount === 0 ? '0' : `${activeIndex + 1}/${matchCount}`}
        </span>
      )}
      <button
        type="button"
        className="chat-search-btn"
        disabled={matchCount === 0}
        aria-label="Previous match"
        onClick={() => step(-1)}
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        className="chat-search-btn"
        disabled={matchCount === 0}
        aria-label="Next match"
        onClick={() => step(1)}
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        className="chat-search-btn"
        aria-label="Close search"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
}
