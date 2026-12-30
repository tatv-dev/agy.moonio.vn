import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Loader2 } from 'lucide-react';
import './UiPrimitives.css';

export type UiButtonVariant = 'ghost' | 'secondary' | 'primary' | 'danger';
export type UiButtonSize = 'xs' | 'sm' | 'md';

export interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: UiButtonVariant;
  size?: UiButtonSize;
  iconOnly?: boolean;
  loading?: boolean;
  active?: boolean;
}

export const UiButton = forwardRef<HTMLButtonElement, UiButtonProps>(function UiButton(
  {
    variant = 'ghost',
    size = 'md',
    iconOnly = false,
    loading = false,
    active,
    disabled,
    type = 'button',
    className,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={className ? `uip-btn ${className}` : 'uip-btn'}
      data-variant={variant}
      data-size={size}
      data-icon-only={iconOnly ? 'true' : undefined}
      aria-pressed={active !== undefined ? active : rest['aria-pressed']}
      disabled={disabled || loading}
      {...rest}
    >
      {loading && <Loader2 size={14} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
});
