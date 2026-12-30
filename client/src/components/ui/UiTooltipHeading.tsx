import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import './UiPrimitives.css';

export interface UiTooltipHeadingProps {
  icon?: ReactNode;
  title: string;
  tooltip: string;
  headingId?: string;
  as?: 'h3' | 'h4';
  className?: string;
}

export function UiTooltipHeading({
  icon,
  title,
  tooltip,
  headingId,
  as = 'h3',
  className,
}: UiTooltipHeadingProps) {
  const Tag = as;
  return (
    <header
      className={className ? `uip-tip-heading ${className}` : 'uip-tip-heading'}
      title={tooltip}
      tabIndex={0}
    >
      {icon}
      <Tag id={headingId}>{title}</Tag>
      <Info size={13} className="uip-tip-info" aria-hidden="true" />
      <span className="uip-tip-popover" role="tooltip">
        {tooltip}
      </span>
    </header>
  );
}
