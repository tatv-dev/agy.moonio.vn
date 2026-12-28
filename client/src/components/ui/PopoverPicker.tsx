import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import './FilterControls.css';

export interface PopoverPickerProps {
  label: string;
  text: string;
  icon?: ReactNode;
  active?: boolean;
  width: number;
  className?: string;
  children: (close: () => void) => ReactNode;
}

export function PopoverPicker({
  label,
  text,
  icon,
  active,
  width,
  className,
  children,
}: PopoverPickerProps) {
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

  return (
    <>
      <button
        type="button"
        ref={trigger}
        popoverTarget={id}
        className={className ? `ui-picker-trigger ${className}` : 'ui-picker-trigger'}
        data-active={active}
        aria-label={`${label}: ${text}`}
        title={text}
      >
        {icon}
        <span>{text}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <div
        ref={popup}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="ui-popover"
        style={{ width }}
        onToggle={e => setOpen(e.currentTarget.matches(':popover-open'))}
      >
        {open && children(() => {
          popup.current?.hidePopover();
          trigger.current?.focus({ preventScroll: true });
        })}
      </div>
    </>
  );
}
