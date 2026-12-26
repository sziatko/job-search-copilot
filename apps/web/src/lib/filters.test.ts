import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dateBounds,
  type FilterSet,
  type FilterStatus,
  type Filters,
  filterChips,
  filterSearchSchema,
  isDefault,
  readFilters,
  toggleStatuses,
  writeFilters,
} from './filters';
import { type CountedTag, sortByUse } from './tags/sortByUse';

type Status = 'NOT_REVIEWED' | 'SAVED_FOR_LATER' | 'DECLINED';
const PAGE: FilterSet<Status> = {
  status: {
    options: ['NOT_REVIEWED', 'SAVED_FOR_LATER', 'DECLINED'],
    initial: ['NOT_REVIEWED'],
  },
  analysis: true,
};
const none: Filters<never> = { status: [], recommendation: [], tag: [] };

describe('dateBounds', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    // Assigning undefined would set the string "undefined".
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  /** `offset` is `getTimezoneOffset()` at `now`: the proof that the zone took effect. */
  function at(timeZone: string, now: string, offset: number) {
    process.env.TZ = timeZone;
    vi.setSystemTime(now);
    expect(new Date().getTimezoneOffset()).toBe(offset);
  }
  const bounds = (filters: Partial<Filters>) => {
    const { from, to } = dateBounds({ ...none, ...filters });
    return [from?.toISOString(), to?.toISOString()];
  };

  it("starts Today at the user's midnight, east of UTC and west of it", () => {
    // 23:30 UTC on the 10th is already the 11th in Tokyo.
    at('Asia/Tokyo', '2026-06-10T23:30:00Z', -540);
    expect(bounds({ added: 'today' })).toEqual(['2026-06-10T15:00:00.000Z', undefined]);
    // 03:00 UTC on the 10th is still the 9th in New York.
    at('America/New_York', '2026-06-10T03:00:00Z', 240);
    expect(bounds({ added: 'today' })).toEqual(['2026-06-09T04:00:00.000Z', undefined]);
  });

  it('counts today into 7 and 30 days, across a clock change', () => {
    // New York moved its clocks on 8 March 2026: midnight was 05:00 UTC before, 04:00 after.
    at('America/New_York', '2026-03-10T16:00:00Z', 240);
    expect(bounds({ added: 'today' })).toEqual(['2026-03-10T04:00:00.000Z', undefined]);
    expect(bounds({ added: '7d' })).toEqual(['2026-03-04T05:00:00.000Z', undefined]);
    expect(bounds({ added: '30d' })).toEqual(['2026-02-09T05:00:00.000Z', undefined]);
  });

  it('takes both ends of a custom range whole, a day of 23 hours too', () => {
    at('America/New_York', '2026-06-10T12:00:00Z', 240);
    expect(bounds({ from: '2026-03-08', to: '2026-03-08' })).toEqual([
      '2026-03-08T05:00:00.000Z',
      '2026-03-09T04:00:00.000Z',
    ]);
    at('Asia/Tokyo', '2026-06-10T12:00:00Z', -540);
    expect(bounds({ from: '2026-12-01' })).toEqual(['2026-11-30T15:00:00.000Z', undefined]);
    expect(bounds({ to: '2026-12-31' })).toEqual([undefined, '2026-12-31T15:00:00.000Z']);
  });

  it('names the local day in the chip, west of UTC too', () => {
    at('America/New_York', '2026-06-10T12:00:00Z', 240);
    expect(filterChips({ ...none, from: '2026-12-01' }, PAGE, undefined)).toEqual([
      { field: 'added', text: 'Added: from 01 Dec 2026' },
    ]);
  });
});

describe('readFilters and writeFilters', () => {
  it('reads an absent status as the default, and writes the default as absent', () => {
    const filters = readFilters({}, PAGE);
    expect(filters.status).toEqual(['NOT_REVIEWED']);
    expect(isDefault(filters, PAGE)).toBe(true);
    expect(writeFilters(filters, PAGE)).toEqual({});
  });

  it('writes one value as a plain string, several as an array in the options order', () => {
    const written = writeFilters(
      { ...none, status: ['DECLINED', 'NOT_REVIEWED'], recommendation: ['SKIP'] },
      PAGE,
    );
    expect(written).toEqual({ status: ['NOT_REVIEWED', 'DECLINED'], recommendation: 'SKIP' });
    expect(readFilters(written, PAGE)).toMatchObject({
      status: ['NOT_REVIEWED', 'DECLINED'],
      recommendation: ['SKIP'],
    });
  });

  it('takes every status checked as none: ALL in the URL, no chip', () => {
    const every = { ...none, status: PAGE.status?.options ?? [] };
    expect(writeFilters(every, PAGE).status).toBe('ALL');
    expect(writeFilters(none, PAGE).status).toBe('ALL');
    expect(readFilters({ status: 'ALL' }, PAGE).status).toEqual([]);
    expect(readFilters({ status: ['DECLINED', 'SAVED_FOR_LATER', 'NOT_REVIEWED'] }, PAGE)).toEqual(
      readFilters({ status: 'ALL' }, PAGE),
    );
  });

  it('drops both ends of a reversed range, and a range beside a preset', () => {
    const reversed = { minScore: 90, maxScore: 10, from: '2026-12-02', to: '2026-12-01' };
    const read = readFilters(reversed, { analysis: true });
    expect(filterChips(read, { analysis: true }, undefined)).toEqual([]);
    expect(readFilters({ added: 'today', from: '2026-12-01' }, { analysis: true })).toEqual({
      ...none,
      added: 'today',
    });
  });

  it('keeps a score of 0 and an open end', () => {
    const filters = readFilters({ minScore: 0 }, { analysis: true });
    expect(writeFilters(filters, { analysis: true })).toEqual({ minScore: 0 });
    expect(filterChips(filters, { analysis: true }, undefined)).toEqual([
      { field: 'score', text: 'Score: from 0' },
    ]);
    expect(filterChips({ ...none, maxScore: 40 }, { analysis: true }, undefined)).toEqual([
      { field: 'score', text: 'Score: up to 40' },
    ]);
  });

  it('reads and writes the tag ids, one as a number, several as an array', () => {
    const set = { analysis: false };
    expect(writeFilters(readFilters({ tag: 2 }, set), set)).toEqual({ tag: 2 });
    expect(writeFilters(readFilters({ tag: [1, 3] }, set), set)).toEqual({ tag: [1, 3] });
    expect(readFilters({ tag: [3, 1, 3] }, set).tag).toEqual([1, 3]);
    for (const junk of ['a', 0, [1, -1], 2 ** 31]) {
      expect(filterSearchSchema.parse({ tag: junk }).tag).toBeUndefined();
    }
  });

  it('reads more than 20 tag ids in the URL as no tag filter', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
    expect(filterSearchSchema.parse({ tag: ids(20) }).tag).toEqual(ids(20));
    expect(filterSearchSchema.parse({ tag: ids(21) }).tag).toBeUndefined();
  });

  it('names the known tags in one chip, by use, and counts the rest', () => {
    const tags: CountedTag[] = [
      { id: 1, name: 'chase', tone: 'GREY', vacancyCount: 1 },
      { id: 2, name: 'remote', tone: 'GREY', vacancyCount: 5 },
    ];
    const filters = { ...none, tag: [1, 2, 999] };
    expect(filterChips(filters, PAGE, tags)).toEqual([
      { field: 'tags', text: 'Tags: remote, chase, +1' },
    ]);
    expect(filterChips(filters, PAGE, undefined)).toEqual([{ field: 'tags', text: 'Tags: +3' }]);
  });

  it('sortByUse puts the most used first, a tie by name', () => {
    const tag = (name: string, vacancyCount: number) =>
      ({ id: vacancyCount, name, tone: 'GREY', vacancyCount }) as const;
    const sorted = sortByUse([tag('b', 1), tag('C', 2), tag('a', 1)]);
    expect(sorted.map(({ name }) => name)).toEqual(['C', 'a', 'b']);
  });

  it('keeps a status that goes alone out of any list', () => {
    const set: FilterSet<'ACTIVE' | 'TIMEOUT' | 'APPLIED' | 'OFFER'> = {
      status: { options: ['APPLIED', 'OFFER'], alone: ['ACTIVE', 'TIMEOUT'], initial: [] },
      analysis: true,
      dateLabel: 'Last change',
    };
    const filters = readFilters({ status: ['OFFER', 'TIMEOUT'], added: 'today' }, set);
    expect(filters.status).toEqual(['TIMEOUT']);
    expect(writeFilters(filters, set).status).toBe('TIMEOUT');
    expect(filterChips(filters, set, undefined).map(({ text }) => text)).toEqual([
      'Status: Timeout',
      'Last change: Today',
    ]);
    // None is the default here, so it is absent from the URL, as every one of the list is.
    expect(writeFilters({ ...none, status: ['APPLIED', 'OFFER'] }, set).status).toBeUndefined();

    const toggled = (current: FilterStatus[], next: FilterStatus[]) =>
      toggleStatuses(current, next, set.status?.alone);
    expect(toggled(['APPLIED', 'OFFER'], ['ACTIVE', 'APPLIED', 'OFFER'])).toEqual(['ACTIVE']);
    expect(toggled(['ACTIVE'], ['ACTIVE', 'TIMEOUT'])).toEqual(['TIMEOUT']);
    expect(toggled(['ACTIVE'], ['ACTIVE', 'OFFER'])).toEqual(['OFFER']);
    expect(toggled(['ACTIVE'], [])).toEqual([]);
  });
});
