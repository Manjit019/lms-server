import { describe, expect, it } from 'vitest';
import { evaluateCourseGoal } from '../modules/learning/goals.calc.js';

const base = {
  today: '2026-12-25',
  startDay: '2026-12-25',
  dueDate: '2027-01-08',
  baselinePercent: 0,
  completed: 0,
  total: 10,
  enrollmentCompleted: false,
};

describe('course goal evaluation', () => {
  it('is on track on the day the goal is set', () => {
    expect(evaluateCourseGoal(base)).toMatchObject({
      status: 'ON_TRACK',
      percent: 0,
      expectedPercent: 0,
      daysLeft: 14,
    });
  });

  it('falls behind when progress lags the straight line to the due date', () => {
    // Started 10 days ago with a 15 day plan: about 67% should be done, 20% is
    const result = evaluateCourseGoal({
      ...base,
      today: '2026-12-25',
      startDay: '2026-12-15',
      dueDate: '2027-01-01',
      completed: 2,
    });
    expect(result.expectedPercent).toBe(59);
    expect(result.status).toBe('BEHIND');
  });

  it('allows a 5 point tolerance', () => {
    const plan = { ...base, startDay: '2026-12-15', dueDate: '2027-01-04' }; // 20 day plan, 10 elapsed
    expect(evaluateCourseGoal({ ...plan, completed: 5 }).status).toBe('ON_TRACK'); // 50% = expected
    expect(evaluateCourseGoal({ ...plan, completed: 4 }).status).toBe('BEHIND'); // 40% vs 50%
  });

  it('measures from the starting progress, not from zero', () => {
    const result = evaluateCourseGoal({
      ...base,
      startDay: '2026-12-18',
      dueDate: '2027-01-01',
      baselinePercent: 50,
      completed: 8,
    });
    // Halfway through the plan, from 50% to 100% means about 75% is expected
    expect(result.expectedPercent).toBe(75);
    expect(result.status).toBe('ON_TRACK');
  });

  it('reports achieved and missed goals', () => {
    expect(evaluateCourseGoal({ ...base, completed: 10 }).status).toBe('ACHIEVED');
    expect(evaluateCourseGoal({ ...base, enrollmentCompleted: true }).status).toBe('ACHIEVED');
    const missed = evaluateCourseGoal({ ...base, today: '2027-01-09', completed: 4 });
    expect(missed.status).toBe('MISSED');
    expect(missed.daysLeft).toBe(0);
  });

  it('works out the pace still needed, counting today as a study day', () => {
    const result = evaluateCourseGoal({
      ...base,
      today: '2027-01-06',
      startDay: '2026-12-25',
      dueDate: '2027-01-08',
      completed: 4,
    });
    expect(result.lessonsRemaining).toBe(6);
    expect(result.daysLeft).toBe(2);
    expect(result.lessonsPerDayNeeded).toBe(2); // 6 lessons over 3 days
  });
});
