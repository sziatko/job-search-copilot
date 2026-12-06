/** Every date the app shows, in one locale (`en-GB`) — a component never builds its own
 * `Intl.DateTimeFormat` or calls `toLocaleDateString()`. A string is an API timestamp. */
const SHORT_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const DATE = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** "1 Dec" — a row in a list, where the year is the current one more often than not. */
export const shortDate = (value: string | Date): string => SHORT_DATE.format(new Date(value));
/** "01 Dec 2026". */
export const date = (value: string | Date): string => DATE.format(new Date(value));
/** "01 Dec 2026, 14:05". */
export const dateTime = (value: string | Date): string => DATE_TIME.format(new Date(value));

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "5 minutes ago", "yesterday". A future timestamp (server/browser clock skew) clamps
 * to "this minute" rather than render a negative number, and an unparseable one fails
 * open like `daysSinceLastMove` — `relative.format` on NaN throws `RangeError`, and
 * there is no error boundary in the router, so one bad stamp would take the whole
 * render with it. */
export function timeAgo(iso: string): string {
  const elapsed = Date.now() - new Date(iso).getTime();
  // Not `elapsed < HOUR`: NaN fails every comparison below and would reach format().
  if (!Number.isFinite(elapsed)) return 'unknown';
  if (elapsed < HOUR) return relative.format(-Math.max(Math.round(elapsed / MINUTE), 0), 'minute');
  if (elapsed < DAY) return relative.format(-Math.round(elapsed / HOUR), 'hour');
  return relative.format(-Math.round(elapsed / DAY), 'day');
}
