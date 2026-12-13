// Single source of truth for permissions. Roles (DB rows) are bundles of these strings.
// Interface access is derived: a user can open an interface if they hold any permission mapped to it.
// Notation is `resource:action` (see docs/decisions.md D12).
export const PERMISSIONS = {
  enquiry: ['enquiry:create'],
  operations: [
    'leads:read', 'leads:write', 'leads:assign',
    'customers:read', 'customers:write',
    'payments:read', 'payments:write',
    'documents:read', 'documents:upload',
    'tasks:read', 'tasks:write',
    'refunds:read', 'refunds:request', 'refunds:approve',
    'commission:read', 'commission:pay',
    'returns:report',
  ],
  admin: [
    'admin:users', 'admin:roles', 'admin:audit', 'admin:templates', 'admin:reminder_rules',
    'dashboard:view',
  ],
} as const;

export type Interface = keyof typeof PERMISSIONS;
export type Permission = (typeof PERMISSIONS)[Interface][number];
export const INTERFACES = Object.keys(PERMISSIONS) as Interface[];
export const ALL_PERMISSIONS = Object.values(PERMISSIONS).flat() as Permission[];

export function interfacesFor(perms: readonly string[]): Interface[] {
  return INTERFACES.filter((i) => PERMISSIONS[i].some((p) => perms.includes(p)));
}

// Seeded once; admin edits them afterwards. Names are PROPOSED until the POC confirms (open question 3).
export const DEFAULT_ROLES: Record<string, Permission[]> = {
  'Head / CXO': ALL_PERMISSIONS,
  'Branch head': [
    'enquiry:create', 'leads:read', 'leads:write', 'leads:assign', 'customers:read', 'customers:write',
    'payments:read', 'payments:write', 'documents:read', 'documents:upload', 'tasks:read', 'tasks:write',
    'refunds:read', 'refunds:request', 'refunds:approve', 'commission:read', 'dashboard:view', 'returns:report',
  ],
  'Operations executive': [
    'enquiry:create', 'leads:read', 'leads:write', 'customers:read', 'customers:write',
    'payments:read', 'payments:write', 'documents:read', 'documents:upload',
    'tasks:read', 'tasks:write', 'refunds:read', 'refunds:request', 'returns:report',
  ],
  'Refund pickup staff': ['refunds:request'],
  'Refund approver': ['refunds:read', 'refunds:approve', 'documents:upload'],
};
