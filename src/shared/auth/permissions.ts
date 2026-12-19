import type { OrgRole } from "../../generated/prisma/client.js";

export type Permission =
  | "org:read"
  | "org:update"
  | "members:read"
  | "members:manage";

export const roleRank: Record<OrgRole, number> = {
    LEARNER: 1,
    INSTRUCTOR: 2,
    ADMIN: 3,
    OWNER: 4,
};

const rolePermissions: Record<OrgRole, readonly Permission[]> = {
  LEARNER: ["org:read"],
  INSTRUCTOR: ["org:read", "members:read"],
  ADMIN: ["org:read", "org:update", "members:read", "members:manage"],
  OWNER: ["org:read", "org:update", "members:read", "members:manage"],
};

export const hasPermission = (role: OrgRole, permission: Permission) =>
  rolePermissions[role].includes(permission);