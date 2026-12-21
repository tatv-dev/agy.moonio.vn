import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

type Props = {
  label: string;
  className?: string;
  disabled?: boolean;
  trigger: ReactNode;
  onOpenChange?: (open: boolean) => void;
  children: (close: () => void) => ReactNode;
};

// The browser's top layer keeps the panel above both docked and full-width chat.
// Native auto popovers handle outside clicks, Escape, and dismissing a sibling.
export function ComposerPopover({ label, className, disabled, trigger, onOpenChange, children }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const place = useCallback(() => {
    const anchor = button.current;
    const popup = panel.current;
    if (!anchor || !popup?.matches(':popover-open')) return;
    if (!anchor.getClientRects().length) { popup.hidePopover(); return; }
    const rect = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const left = viewport?.offsetLeft ?? 0;
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const above = Math.max(0, rect.top - top - 16);
    const below = Math.max(0, bottom - rect.bottom - 16);
    const lift = above >= Math.min(280, below);
    popup.style.maxWidth = `${Math.max(0, width - 16)}px`;
    popup.style.maxHeight = `${lift ? above : below}px`;
    popup.style.left = `${Math.max(left + 8, Math.min(rect.left, left + width - popup.offsetWidth - 8))}px`;
    popup.style.top = lift ? 'auto' : `${rect.bottom + 8}px`;
    popup.style.bottom = lift ? `${window.innerHeight - rect.top + 8}px` : 'auto';
  }, []);

  useEffect(() => {
    if (!open) return;
    const anchor = button.current;
    const popup = panel.current;
    if (!anchor || !popup) return;
    if (disabled) { popup.hidePopover(); return; }
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(popup);
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && popup.matches(':popover-open')) popup.hidePopover();
    });
    visibility.observe(anchor);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [open, disabled, place]);

  function close() {
    if (panel.current?.matches(':popover-open')) panel.current.hidePopover();
    button.current?.focus();
  }

  return <>
    <button ref={button} type="button" className="composer-choice" aria-label={label} aria-controls={id} aria-expanded={open} popoverTarget={id} disabled={disabled}>{trigger}</button>
    <div id={id} ref={panel} popover="auto" role="group" aria-label={label} className={`composer-popover${className ? ` ${className}` : ''}`} onToggle={event => {
      const visible = event.currentTarget.matches(':popover-open');
      setOpen(visible);
      onOpenChange?.(visible);
      if (visible) place();
    }}>
      {open && children(close)}
    </div>
  </>;
}
