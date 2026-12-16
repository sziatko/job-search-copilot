import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';

/** A list page's table, or the line in its place: why it failed to load, or that it is empty.
 * Outside the table, which is wider than a phone's screen. */
export function TableOrState({
  error,
  empty,
  children,
}: {
  /** The finished line, or null. */
  error: string | null;
  empty: string | null;
  children: ReactNode;
}) {
  const line = error ?? empty;
  return line === null ? children : <EmptyState>{line}</EmptyState>;
}
