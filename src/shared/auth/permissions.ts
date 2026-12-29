import type { OrgRole } from '../../generated/prisma/client.js';

export type Permission =
  | 'org:read'
  | 'org:update'
  | 'members:read'
  | 'members:manage'
  | 'courses:read'
  | 'courses:write'
  | 'courses:publish'
  | 'courses:delete'
  | 'enrollments:read'
  | 'enrollments:manage'
  | 'announcements:write'
  | 'discussions:moderate'
  | 'messages:moderate'
  | 'certificates:manage'
  | 'certificates:issue'
  | 'analytics:read'
  | 'analytics:org'
  | 'live:schedule'
  | 'audit:read';

export const roleRank: Record<OrgRole, number> = {
  LEARNER: 1,
  INSTRUCTOR: 2,
  ADMIN: 3,
  OWNER: 4,
};

const rolePermissions: Record<OrgRole, readonly Permission[]> = {
  LEARNER: ['org:read', 'courses:read'],
  INSTRUCTOR: [
    'org:read',
    'members:read',
    'courses:read',
    'courses:write',
    'enrollments:read',
    'announcements:write',
    'discussions:moderate',
    'certificates:issue',
    'analytics:read',
    'live:schedule',
  ],
  ADMIN: [
    'org:read',
    'org:update',
    'members:read',
    'members:manage',
    'courses:read',
    'courses:write',
    'courses:publish',
    'courses:delete',
    'enrollments:read',
    'enrollments:manage',
    'announcements:write',
    'discussions:moderate',
    'messages:moderate',
    'certificates:manage',
    'certificates:issue',
    'analytics:read',
    'analytics:org',
    'live:schedule',
    'audit:read',
  ],
  OWNER: [
    'org:read',
    'org:update',
    'members:read',
    'members:manage',
    'courses:read',
    'courses:write',
    'courses:publish',
    'courses:delete',
    'enrollments:read',
    'enrollments:manage',
    'announcements:write',
    'discussions:moderate',
    'messages:moderate',
    'certificates:manage',
    'certificates:issue',
    'analytics:read',
    'analytics:org',
    'live:schedule',
    'audit:read',
  ],
};
export const hasPermission = (role: OrgRole, permission: Permission) =>
  rolePermissions[role].includes(permission);
