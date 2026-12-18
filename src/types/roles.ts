export const USER_ROLES = ['owner', 'manager', 'cashier'] as const
export type UserRole = (typeof USER_ROLES)[number]

export const PAYMENT_METHODS = ['cash', 'qris', 'transfer', 'debit'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

/** Matriks izin sisi-klien (UI saja). Penegakan sebenarnya ada di RLS Supabase. */
export const ROLE_PERMISSIONS: Record<UserRole, readonly string[]> = {
  owner: ['pos', 'shifts', 'products', 'inventory', 'reports', 'profit', 'settings', 'staff'],
  manager: ['pos', 'shifts', 'products', 'inventory', 'reports', 'settings'],
  cashier: ['pos', 'shifts'],
}

export const can = (role: UserRole | null | undefined, permission: string): boolean =>
  !!role && ROLE_PERMISSIONS[role].includes(permission)
