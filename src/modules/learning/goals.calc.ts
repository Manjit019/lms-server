export type GoalStatus = 'ON_TRACK' | 'BEHIND' | 'MISSED' | 'ACHIEVED';

const dayNumber = (day: string) => Math.floor(new Date(`${day}T00:00:00Z`).getTime() / 86_400_000);

export function evaluateCourseGoal(input: {
  today: string;
  startDay: string;
  dueDate: string;
  baselinePercent: number;
  completed: number;
  total: number;
  enrollmentCompleted: boolean;
}) {
  const percent = input.total > 0 ? Math.round((input.completed * 100) / input.total) : 0;
  const lessonsRemaining = Math.max(0, input.total - input.completed);
  const daysLeft = Math.max(0, dayNumber(input.dueDate) - dayNumber(input.today));

  const span = dayNumber(input.dueDate) - dayNumber(input.startDay);
  const elapsed = Math.min(
    Math.max(dayNumber(input.today) - dayNumber(input.startDay), 0),
    Math.max(span, 0),
  );
  const fraction = span > 0 ? elapsed / span : 1;
  const expectedPercent = Math.round(
    input.baselinePercent + (100 - input.baselinePercent) * fraction,
  );

  const done = input.enrollmentCompleted || (input.total > 0 && lessonsRemaining === 0);
  const status: GoalStatus = done
    ? 'ACHIEVED'
    : input.today > input.dueDate
      ? 'MISSED'
      : percent + 5 >= expectedPercent
        ? 'ON_TRACK'
        : 'BEHIND';

  const lessonsPerDayNeeded = done
    ? 0
    : Math.round((lessonsRemaining / Math.max(1, daysLeft + 1)) * 10) / 10;

  return { status, percent, expectedPercent, daysLeft, lessonsRemaining, lessonsPerDayNeeded };
}
