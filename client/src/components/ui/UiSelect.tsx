import { forwardRef, type SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import './UiPrimitives.css';

export interface UiSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
}

export const UiSelect = forwardRef<HTMLSelectElement, UiSelectProps>(function UiSelect(
  { wrapperClassName, className, children, ...rest },
  ref,
) {
  return (
    <div className={wrapperClassName ? `uip-select-wrap ${wrapperClassName}` : 'uip-select-wrap'}>
      <select
        ref={ref}
        className={className ? `uip-select ${className}` : 'uip-select'}
        {...rest}
      >
        {children}
      </select>
      <ChevronDown size={15} className="uip-select-chevron" aria-hidden="true" />
    </div>
  );
});
