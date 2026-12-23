import type { Db } from '../../shared/db/tenant.js';
import { resolveSettings, type SettingsOverrides } from './settings.registry.js';

export async function getOrgSettings(db: Db, orgId: string) {
  const org = await db.organization.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });
  return resolveSettings((org?.settings ?? {}) as SettingsOverrides);
}
