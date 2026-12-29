import { z } from 'zod';
import { sessionParamsSchema } from './live.schema.js';

const uuid = z.string().uuid();
const int = z.number().int();

export const participantParamsSchema = sessionParamsSchema.extend({ userId: uuid });
export const pollParamsSchema = sessionParamsSchema.extend({ pollId: uuid });

export const removeBodySchema = z.object({ ban: z.boolean().default(true) });
export const pollBodySchema = z.object({
  question: z.string().trim().min(3).max(200),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(6),
});
export const voteBodySchema = z.object({ optionIndex: int.min(0).max(5) });

export const participantsSchema = z.array(
  z.object({
    userId: uuid,
    name: z.string(),
    joinedAt: z.string(),
    handRaisedAt: z.string().nullable(),
    canSpeak: z.boolean(),
    chatAllowed: z.boolean(),
    mediaMuted: z.boolean(),
  }),
);

export const pollSchema = z.object({
  id: uuid,
  question: z.string(),
  options: z.array(z.string()),
  status: z.enum(['OPEN', 'CLOSED']),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  results: z.array(int).nullable(),
  totalVotes: int.nullable(),
  myVote: int.nullable(),
});
export const pollListSchema = z.array(pollSchema);

export const okSchema = z.object({ ok: z.literal(true) });
export const mutedSchema = z.object({ muted: int });
export const handSchema = z.object({ raisedAt: z.string().nullable() });
export const chatSchema = z.object({ chatEnabled: z.boolean() });
