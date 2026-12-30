import type { ReactNode } from 'react';
import './UiPrimitives.css';

export type UiBadgeTone = 'neutral' | 'accent' | 'positive' | 'warning' | 'danger';

export interface UiBadgeProps {
  tone?: UiBadgeTone;
  title?: string;
  className?: string;
  children: ReactNode;
}

export function UiBadge({
  tone = 'neutral',
  title,
  className,
  children,
}: UiBadgeProps) {
  return (
    <span
      className={className ? `uip-badge ${className}` : 'uip-badge'}
      data-tone={tone}
      title={title}
    >
      {children}
    </span>
  );
}
