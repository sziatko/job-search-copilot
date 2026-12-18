import { type ArgumentMetadata, BadRequestException, type PipeTransform } from '@nestjs/common';

/** The root object or array is level 1, each one inside it adds 1; a string, a number or `null`
 * is not a level. The deepest real body has 4. */
export const MAX_DEPTH = 20;

/** One walk for both checks. It throws before it goes past `MAX_DEPTH`, so it cannot overflow. */
const check = (value: unknown, depth: number): void => {
  if (typeof value === 'string') {
    if (value.includes('\0')) {
      throw new BadRequestException('A string must not hold a NUL character');
    }
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  if (depth > MAX_DEPTH) {
    throw new BadRequestException(`A body or query must not nest deeper than ${MAX_DEPTH} levels`);
  }
  for (const inner of Object.values(value)) check(inner, depth + 1);
};

/** A body or query that nests deeper than `MAX_DEPTH` is a 400: the pipes after this one
 * recurse and overflow the stack, a 500. A NUL in any string of it is a 400 too: Postgres
 * refuses it, a 500. A custom parameter (`CurrentUserId`, `CallerSource`) is the server's own,
 * not input. */
export class RejectNulPipe implements PipeTransform {
  transform(value: unknown, { type }: ArgumentMetadata) {
    if (type === 'body' || type === 'query') check(value, 1);
    return value;
  }
}
