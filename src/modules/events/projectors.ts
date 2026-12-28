import type { Db } from '../../shared/db/tenant.js';
import { issueOnCompletion } from '../certificates/certificates.core.js';
import type { EventRow } from '../notifications/notification-handlers.js';

/** Handles event-based database updates like issuing certificates and awarding points. */
export type Projector = (db: Db, event: EventRow) => Promise<void>;

export const PROJECTORS: Record<string, Projector[]> = {
  'course.completed': [issueOnCompletion],
};
