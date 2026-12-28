import { Search, X } from 'lucide-react';
import './FilterControls.css';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  maxLength?: number;
  clearable?: boolean;
  className?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search…',
  ariaLabel = 'Search',
  maxLength,
  clearable = true,
  className,
}: SearchInputProps) {
  return (
    <div className={className ? `ui-search ${className}` : 'ui-search'}>
      <Search size={15} aria-hidden="true" />
      <input
        type="search"
        aria-label={ariaLabel}
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        onChange={e => onChange(e.target.value)}
      />
      {clearable && value && (
        <button type="button" aria-label="Clear search" onClick={() => onChange('')}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
