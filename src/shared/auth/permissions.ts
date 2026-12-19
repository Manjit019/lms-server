import type { OrgRole } from "../../generated/prisma/client.js";

export type Permission =
  | "org:read"
  | "org:update"
  | "members:read"
  | "members:manage"
  | "courses:read"
  | "courses:write"
  | "courses:publish"
  | "courses:delete";

export const roleRank: Record<OrgRole, number> = {
    LEARNER: 1,
    INSTRUCTOR: 2,
    ADMIN: 3,
    OWNER: 4,
};

const rolePermissions: Record<OrgRole, readonly Permission[]> = {
  LEARNER: ["org:read", "courses:read"],
  INSTRUCTOR: ["org:read", "members:read", "courses:read", "courses:write"],
  ADMIN: [
    "org:read",
    "org:update",
    "members:read",
    "members:manage",
    "courses:read",
    "courses:write",
    "courses:publish",
    "courses:delete",
  ],
  OWNER: [
    "org:read",
    "org:update",
    "members:read",
    "members:manage",
    "courses:read",
    "courses:write",
    "courses:publish",
    "courses:delete",
  ],
};

export const hasPermission = (role: OrgRole, permission: Permission) =>
  rolePermissions[role].includes(permission);