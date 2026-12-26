import { type TagRef, tagKey } from './types';

/** A tag as `GET /tags` lists it. */
export type CountedTag = TagRef & { vacancyCount: number };

/** The most used first, a tie by name. */
export function sortByUse<T extends CountedTag>(tags: readonly T[]): T[] {
  return [...tags].sort(
    (a, b) => b.vacancyCount - a.vacancyCount || tagKey(a.name).localeCompare(tagKey(b.name)),
  );
}
