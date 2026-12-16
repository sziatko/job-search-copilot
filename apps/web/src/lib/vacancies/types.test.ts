import { describe, expect, it } from 'vitest';
import { isDialogAction, ROW_ACTION } from './types';

describe('isDialogAction', () => {
  it('holds for the three actions that ask first, and no other', () => {
    expect(Object.values(ROW_ACTION).filter(isDialogAction)).toEqual([
      'SAVED_FOR_LATER',
      'DECLINED',
      'APPLIED',
    ]);
  });
});
