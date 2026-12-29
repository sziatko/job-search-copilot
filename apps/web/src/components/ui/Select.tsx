import { TONE, type Tone } from './tone';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

/** Native `<select>` wrapper. Disabled while its row saves. With a `tone` it is outlined in the
 * colour of its value, as a `Tag` is. */
export function Select<T extends string>({
  label,
  value,
  options,
  tone,
  disabled,
  onChange,
}: {
  /** The accessible name. */
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  tone?: Tone;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as T)}
      className={`rounded-sm border px-2 py-2 text-small font-semibold disabled:cursor-wait disabled:opacity-50 ${tone ? `${TONE[tone]} hover:bg-hover` : 'border-border-field bg-transparent text-ink'}`}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value} className="bg-surface text-ink">
          {option.label}
        </option>
      ))}
    </select>
  );
}
