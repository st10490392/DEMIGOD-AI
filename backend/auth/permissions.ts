import type { Role } from '../../shared/domain';

export const PERMISSIONS = [
  'users:read',
  'users:manage',
  'users:assign_staff_role',
  'licences:read',
  'licences:issue',
  'licences:issue_founder',
  'licences:manage',
  'audit:read',
  'system:read',
  'flags:write',
  'execution:kill_switch',
  'strategy:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ADMIN: Permission[] = ['users:read', 'licences:read', 'licences:issue', 'licences:manage', 'audit:read', 'system:read'];

/** Server-side role → permission map. The client never decides authorisation. */
export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  USER: new Set(),
  ADMIN: new Set(ADMIN),
  CODEPHANTOM_ADMIN: new Set(PERMISSIONS),
};

export function hasPermission(role: string, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role as Role]?.has(permission) ?? false;
}

export const isStaff = (role: string): boolean => role === 'ADMIN' || role === 'CODEPHANTOM_ADMIN';

export function permissionsFor(role: string): Permission[] {
  return [...(ROLE_PERMISSIONS[role as Role] ?? [])];
}
