// Single source of truth for permissions. Roles (DB rows) are bundles of these strings.
// Interface access is derived: a user can open an interface if they hold any permission mapped to it.
export const PERMISSIONS = {
  enquiry: ['enquiry.create'],
  operations: [
    'leads.view', 'leads.edit', 'leads.assign',
    'payments.view', 'payments.record',
    'documents.view', 'documents.upload',
    'commission.view', 'commission.pay',
    'tasks.view',
    'refunds.view', 'refunds.create', 'refunds.approve', 'refunds.record_payment', 'refunds.bank_details.view',
  ],
  marketing: ['marketing.view', 'marketing.edit'],
  service: ['service.view', 'service.edit'],
  admin: ['admin.users', 'admin.data', 'dashboard.view'],
} as const;

export type Interface = keyof typeof PERMISSIONS;
export type Permission = (typeof PERMISSIONS)[Interface][number];
export const INTERFACES = Object.keys(PERMISSIONS) as Interface[];
export const ALL_PERMISSIONS = Object.values(PERMISSIONS).flat() as Permission[];

export function interfacesFor(perms: readonly string[]): Interface[] {
  return INTERFACES.filter((i) => PERMISSIONS[i].some((p) => perms.includes(p)));
}

// Default roles from the brief (section 4). Seeded once; admin edits them afterwards.
export const DEFAULT_ROLES: Record<string, Permission[]> = {
  'Head / CXO': ALL_PERMISSIONS,
  'Branch head': [
    'enquiry.create', 'leads.view', 'leads.edit', 'leads.assign', 'payments.view', 'payments.record',
    'documents.view', 'documents.upload', 'commission.view', 'tasks.view', 'refunds.view',
    'marketing.view', 'service.view', 'dashboard.view',
  ],
  'Operations executive': [
    'enquiry.create', 'leads.view', 'leads.edit', 'payments.view', 'payments.record',
    'documents.view', 'documents.upload', 'tasks.view',
  ],
  'Marketing agent': ['marketing.view', 'marketing.edit'],
  'Service technician': ['service.view', 'service.edit', 'documents.upload'],
  'Refund pickup staff': ['refunds.create'],
  'Refund approver': ['refunds.view', 'refunds.approve', 'refunds.record_payment', 'refunds.bank_details.view', 'documents.upload'],
};
