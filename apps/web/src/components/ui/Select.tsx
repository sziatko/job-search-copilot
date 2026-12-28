export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

/** Native `<select>` wrapper. Disabled while its row saves. */
export function Select<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  /** The accessible name. */
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as T)}
      className="rounded-full border border-button-border bg-button px-2 py-2 text-small font-semibold text-ink disabled:cursor-wait disabled:opacity-50"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
