import { useRef } from 'react';

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function SidebarSplitter({ axis, className, label, controls, value, min, max, step, scale = 1, onChange }: {
  axis: 'x' | 'y'; className?: string; label: string; controls: string; value: number; min: number; max: number;
  step: number; scale?: number | (() => number); onChange: (value: number) => void;
}) {
  const drag = useRef<{ id: number; start: number; value: number } | null>(null);
  const coordinate = (event: { clientX: number; clientY: number }) => axis === 'x' ? event.clientX : event.clientY;
  const change = (next: number) => onChange(clamp(Math.round(next), min, max));
  return <div className={`workspace-splitter workspace-splitter-${axis}${className ? ` ${className}` : ''}`} role="separator" tabIndex={0}
    aria-label={label} aria-controls={controls} aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value}${axis === 'x' ? ' px' : '%'}`}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, start: coordinate(event), value };
    }} onPointerMove={event => {
      const start = drag.current;
      if (start?.id === event.pointerId) change(start.value + (coordinate(event) - start.start) * (typeof scale === 'function' ? scale() : scale));
    }} onLostPointerCapture={() => { drag.current = null; }}
    onKeyDown={event => {
      const decrease = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
      const increase = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
      const next = event.key === decrease ? value - step : event.key === increase ? value + step : event.key === 'Home' ? min : event.key === 'End' ? max : null;
      if (next !== null) { event.preventDefault(); change(next); }
    }} />;
}
