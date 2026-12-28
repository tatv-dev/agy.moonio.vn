import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { PopoverPicker } from './PopoverPicker';
import { SearchInput } from './SearchInput';
import './FilterControls.css';

export type SelectOption = string | { value: string; label: string };

export interface SearchableSelectProps {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  allLabel?: string;
  placeholder?: string;
  searchAriaLabel?: string;
  emptyText?: string;
  icon?: ReactNode;
  width?: number;
  searchable?: boolean;
  className?: string;
}

function normalizeOptions(options: SelectOption[]): Array<{ value: string; label: string }> {
  return options.map(opt => (typeof opt === 'string' ? { value: opt, label: opt } : opt));
}

function SelectMenu({
  options,
  value,
  allLabel,
  placeholder,
  searchAriaLabel,
  emptyText,
  searchable,
  onSelect,
}: {
  options: Array<{ value: string; label: string }>;
  value: string;
  allLabel?: string;
  placeholder: string;
  searchAriaLabel: string;
  emptyText: string;
  searchable: boolean;
  onSelect: (value: string) => void;
}) {
  const [term, setTerm] = useState('');
  const normalizedTerm = term.trim().toLowerCase();
  const matches = searchable && normalizedTerm
    ? options.filter(item => item.label.toLowerCase().includes(normalizedTerm) || item.value.toLowerCase().includes(normalizedTerm))
    : options;

  const items = allLabel !== undefined ? [{ value: '', label: allLabel }, ...matches] : matches;

  return (
    <div className="ui-select-menu">
      {searchable && (
        <SearchInput
          value={term}
          onChange={setTerm}
          placeholder={placeholder}
          ariaLabel={searchAriaLabel}
        />
      )}
      <div className="ui-select-list">
        {items.map(item => (
          <button
            type="button"
            key={item.value}
            aria-pressed={item.value === value}
            onClick={() => onSelect(item.value)}
          >
            {item.label}
            {item.value === value && <Check size={15} aria-hidden="true" />}
          </button>
        ))}
        {!matches.length && normalizedTerm && <p>{emptyText}</p>}
      </div>
    </div>
  );
}

export function SearchableSelect({
  label,
  value,
  options,
  onChange,
  allLabel,
  placeholder = 'Search…',
  searchAriaLabel = `Search ${label.toLowerCase()}`,
  emptyText = 'No matching options',
  icon,
  width = 260,
  searchable = true,
  className,
}: SearchableSelectProps) {
  const normalized = normalizeOptions(options);
  const selected = normalized.find(item => item.value === value);
  const triggerText = selected?.label || (value || allLabel || 'Select…');

  return (
    <PopoverPicker
      label={label}
      text={triggerText}
      icon={icon}
      active={Boolean(value)}
      width={width}
      className={className}
    >
      {close => (
        <SelectMenu
          options={normalized}
          value={value}
          allLabel={allLabel}
          placeholder={placeholder}
          searchAriaLabel={searchAriaLabel}
          emptyText={emptyText}
          searchable={searchable}
          onSelect={next => {
            onChange(next);
            close();
          }}
        />
      )}
    </PopoverPicker>
  );
}
