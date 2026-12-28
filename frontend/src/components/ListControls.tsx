/** Search and filters above a list. */
import type { ReactNode } from 'react';
import type { SubjectId } from '../lib/api';
import styles from './ListControls.module.css';
import ui from './ui.module.css';
import { MAX_SEARCH } from './useSearchText';

export function ListControls({ children }: { children: ReactNode }) {
  return <div className={styles.controls}>{children}</div>;
}

interface SearchFieldProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}

export function SearchField({
  label,
  placeholder,
  value,
  onChange,
}: SearchFieldProps) {
  return (
    <label className={styles.search}>
      <span className="visually-hidden">{label}</span>
      <input
        className={ui.input}
        type="search"
        placeholder={placeholder}
        maxLength={MAX_SEARCH}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

interface FilterChipsProps<Value extends string> {
  options: { value: Value; label: string; subject?: SubjectId }[];
  value: Value;
  onChange: (value: Value) => void;
}

export function FilterChips<Value extends string>({
  options,
  value,
  onChange,
}: FilterChipsProps<Value>) {
  return (
    <div className={styles.filters} role="group" aria-label="Filter">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-subject={option.subject}
          className={styles.filter}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
