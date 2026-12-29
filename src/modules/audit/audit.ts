import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

export type AuditAction =
  | 'auth.login'
  | 'auth.login_locked'
  | 'auth.password_changed'
  | 'auth.2fa_enabled'
  | 'auth.2fa_disabled'
  | 'auth.2fa_recovery_used'
  | 'auth.2fa_recovery_regenerated'
  | 'member.added'
  | 'member.role_changed'
  | 'member.removed'
  | 'org.settings_updated'
  | 'course.status_changed'
  | 'certificate.revoked'
  | 'export.requested'
  | 'recording.started'
  | 'recording.deleted'
  | 'live.participant_removed';

export type AuditEntry = {
  orgId?: string | null;
  actorId?: string | null;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  ip?: string;
  userAgent?: string;
  // Never put secrets, tokens or message contents in here
  metadata?: Record<string, unknown>;
};

// Works with the main client or a transaction client
type AuditDb = Pick<PrismaClient, 'auditLog'>;

export async function recordAudit(db: AuditDb, entry: AuditEntry, log?: FastifyBaseLogger) {
  try {
    await db.auditLog.createMany({
      data: [
        {
          orgId: entry.orgId ?? null,
          actorId: entry.actorId ?? null,
          action: entry.action,
          targetType: entry.targetType ?? null,
          targetId: entry.targetId ?? null,
          ip: entry.ip ?? null,
          userAgent: entry.userAgent?.slice(0, 300) ?? null,
          metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
        },
      ],
    });
  } catch (err) {
    if (!log) throw err;
    log.error({ err, action: entry.action }, 'Failed to write audit log entry');
  }
}

export const auditMeta = (request: FastifyRequest) => ({
  actorId: request.user.sub,
  ip: request.ip,
  userAgent: request.headers['user-agent'],
});
