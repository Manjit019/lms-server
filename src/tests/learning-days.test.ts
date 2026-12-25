import { describe, expect, it } from 'vitest';
import { computeStreak, localDay, shiftDay, weekStart } from '../modules/learning/learning.days.js';

describe('learning days', () => {
  it('computes the local day in a given time zone', () => {
    const instant = new Date('2026-12-25T23:30:00Z');
    expect(localDay('UTC', instant)).toBe('2026-12-25');
    expect(localDay('Asia/Tokyo', instant)).toBe('2026-12-26');
    expect(localDay('America/Los_Angeles', instant)).toBe('2026-12-25');
  });

  it('shifts days across month and year boundaries', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('finds the Monday of a week', () => {
    expect(weekStart('2026-12-25')).toBe('2026-12-21'); // a Friday
    expect(weekStart('2026-12-21')).toBe('2026-12-21'); // already a Monday
    expect(weekStart('2026-12-27')).toBe('2026-12-21'); // a Sunday
  });

  it('counts consecutive days, and keeps a streak alive until the day ends', () => {
    const active = ['2026-12-25', '2026-12-24', '2026-12-23'];
    expect(computeStreak(active, '2026-12-25')).toEqual({
      current: 3,
      longest: 3,
      activeToday: true,
    });

    // Studied through yesterday but not yet today: still counts
    expect(computeStreak(active, '2026-12-26')).toMatchObject({ current: 3, activeToday: false });
    // A whole day missed: the streak is broken
    expect(computeStreak(active, '2026-12-27').current).toBe(0);
  });

  it('tracks the longest streak separately from the current one', () => {
    const days = ['2026-12-25', '2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07'];
    expect(computeStreak(days, '2026-12-25')).toEqual({
      current: 1,
      longest: 4,
      activeToday: true,
    });
    expect(computeStreak([], '2026-12-25')).toEqual({ current: 0, longest: 0, activeToday: false });
  });
});
