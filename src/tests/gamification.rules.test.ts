import { describe, expect, it } from 'vitest';
import { earnedBadgeIds } from '../modules/gamification/badges.js';
import { levelFor, levelProgress } from '../modules/gamification/levels.js';
import { weekStart } from '../modules/gamification/challenges.js';

describe('gamification rules', () => {
  it('maps XP to levels', () => {
    expect(levelFor(0)).toBe(1);
    expect(levelFor(49)).toBe(1);
    expect(levelFor(50)).toBe(2);
    expect(levelFor(199)).toBe(2);
    expect(levelFor(200)).toBe(3);
    expect(levelProgress(120)).toEqual({ level: 2, xp: 120, xpIntoLevel: 70, xpForNextLevel: 150 });
  });

  it('awards badges from stats', () => {
    const none = { lessons: 0, quizzesPassed: 0, perfectQuizzes: 0, courses: 0, streak: 0 };
    expect(earnedBadgeIds(none)).toEqual([]);
    expect(earnedBadgeIds({ ...none, lessons: 10, courses: 1, streak: 7 })).toEqual([
      'first-steps',
      'getting-going',
      'graduate',
      'on-a-roll',
    ]);
  });

  it('finds the Monday of a week', () => {
    expect(weekStart('2026-12-28')).toBe('2026-12-28'); // a Monday
    expect(weekStart('2026-12-29')).toBe('2026-12-28');
    expect(weekStart('2027-01-03')).toBe('2026-12-28'); // a Sunday
  });
});
