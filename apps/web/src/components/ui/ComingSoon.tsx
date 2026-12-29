import type { ComponentType, SVGProps } from 'react';
import { CenterColumn } from './CenterColumn';
import { TONE_FILL } from './tone';

/** What a feature with no backend behind it yet will be: its icon, a line, a list. */
export function ComingSoon({
  icon: Icon,
  title,
  description,
  items,
}: {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  title: string;
  description: string;
  items?: string[];
}) {
  return (
    <CenterColumn>
      <div className={`flex size-13 items-center justify-center rounded-md ${TONE_FILL.accent}`}>
        <Icon className="size-6" />
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {items && (
        <div className="flex w-full flex-col gap-1 rounded-md border border-border bg-surface-alt px-4 py-3 text-left text-small text-ink-soft">
          {items.map((item) => (
            <div key={item}>· {item}</div>
          ))}
        </div>
      )}
    </CenterColumn>
  );
}
