export const xpForLevel = (level: number) => 50 * (level - 1) ** 2;
export const levelFor = (xp: number) => Math.floor(Math.sqrt(Math.max(0, xp) / 50)) + 1;

export function levelProgress(xp: number) {
  const level = levelFor(xp);
  const floor = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, xp, xpIntoLevel: xp - floor, xpForNextLevel: next - floor };
}

export const XP = {
  lesson: 10,
  quizPassed: 25,
  quizPerfect: 10,
  course: 100,
} as const;

export const STREAK_MILESTONES = [
  { days: 7, points: 25 },
  { days: 30, points: 100 },
] as const;
