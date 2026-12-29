export type BadgeStats = {
  lessons: number;
  quizzesPassed: number;
  perfectQuizzes: number;
  courses: number;
  streak: number;
};

export type BadgeDef = {
  id: string;
  name: string;
  description: string;
  earned: (stats: BadgeStats) => boolean;
};

export const BADGES: BadgeDef[] = [
  {
    id: 'first-steps',
    name: 'First Steps',
    description: 'Complete your first lesson.',
    earned: (s) => s.lessons >= 1,
  },
  {
    id: 'getting-going',
    name: 'Getting Going',
    description: 'Complete 10 lessons.',
    earned: (s) => s.lessons >= 10,
  },
  {
    id: 'dedicated',
    name: 'Dedicated',
    description: 'Complete 50 lessons.',
    earned: (s) => s.lessons >= 50,
  },
  {
    id: 'graduate',
    name: 'Graduate',
    description: 'Complete a course.',
    earned: (s) => s.courses >= 1,
  },
  {
    id: 'scholar',
    name: 'Scholar',
    description: 'Complete 5 courses.',
    earned: (s) => s.courses >= 5,
  },
  {
    id: 'sharp-mind',
    name: 'Sharp Mind',
    description: 'Score 100% on a quiz.',
    earned: (s) => s.perfectQuizzes >= 1,
  },
  {
    id: 'quiz-master',
    name: 'Quiz Master',
    description: 'Pass 10 quizzes.',
    earned: (s) => s.quizzesPassed >= 10,
  },
  {
    id: 'on-a-roll',
    name: 'On a Roll',
    description: 'Learn 7 days in a row.',
    earned: (s) => s.streak >= 7,
  },
  {
    id: 'unstoppable',
    name: 'Unstoppable',
    description: 'Learn 30 days in a row.',
    earned: (s) => s.streak >= 30,
  },
];

export const earnedBadgeIds = (stats: BadgeStats) =>
  BADGES.filter((b) => b.earned(stats)).map((b) => b.id);
