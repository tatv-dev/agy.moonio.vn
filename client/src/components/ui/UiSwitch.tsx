import './UiPrimitives.css';

export interface UiSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  title?: string;
  disabled?: boolean;
  className?: string;
}

export function UiSwitch({
  checked,
  onChange,
  label,
  title,
  disabled,
  className,
}: UiSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      className={className ? `uip-switch ${className}` : 'uip-switch'}
      onClick={() => onChange(!checked)}
    >
      <span className="uip-switch-track" aria-hidden="true" />
    </button>
  );
}
