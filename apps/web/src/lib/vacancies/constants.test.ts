import { describe, expect, it } from 'vitest';
import { STATUS_TAGS } from './constants';

describe('STATUS_TAGS', () => {
  it('gives every status its tone', () => {
    const tones = Object.entries(STATUS_TAGS).map(([status, { tone }]) => [status, tone]);
    expect(Object.fromEntries(tones)).toEqual({
      NEW: 'fresh',
      NOT_REVIEWED: 'waiting',
      SAVED_FOR_LATER: 'saved',
      DECLINED: 'declined',
      UNAVAILABLE: 'neutral',
      FILTERED_OUT: 'filtered',
      APPLIED: 'good',
      ACTION_NEEDED: 'warn',
      INTERVIEW: 'interview',
      AWAITING: 'awaiting',
      OFFER: 'offer',
      REJECTED: 'bad',
    });
  });
});
