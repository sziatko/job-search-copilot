import { isISO8601, isRFC3339 } from 'class-validator';

/** `A,B` as a list; a repeated `?x=A&x=B` gives the same one. */
export function queryList(value: unknown): string[] | undefined {
  return value == null ? undefined : String(value).split(',');
}

/** A number; a blank string stays one for `@IsInt` to refuse, as `Number('')` is 0. */
export function queryNumber(value: unknown): unknown {
  return String(value).trim() === '' ? value : Number(value);
}

/** An instant with its zone (`…Z`, `…+02:00`) as a Date; anything else, a bare day
 * included, is left for `@IsDate` to refuse. `strict` refuses 31 February. */
export function queryInstant(value: unknown): unknown {
  return isRFC3339(value) && isISO8601(value, { strict: true }) ? new Date(String(value)) : value;
}
