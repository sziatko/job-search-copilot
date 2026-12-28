import { describe, expect, it } from 'vitest';
import { STATUS_TAGS } from './constants';

describe('STATUS_TAGS', () => {
  it('gives every status its tone', () => {
    const tones = Object.entries(STATUS_TAGS).map(([status, { tone }]) => [status, tone]);
    expect(Object.fromEntries(tones)).toEqual({
      NEW: 'neutral',
      NOT_REVIEWED: 'neutral',
      SAVED_FOR_LATER: 'saved',
      DECLINED: 'closed',
      UNAVAILABLE: 'closed',
      FILTERED_OUT: 'closed',
      APPLIED: 'good',
      ACTION_NEEDED: 'warn',
      INTERVIEW: 'interview',
      AWAITING: 'neutral',
      OFFER: 'offer',
      REJECTED: 'bad',
    });
  });
});
