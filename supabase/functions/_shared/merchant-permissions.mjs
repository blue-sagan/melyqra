// Merchant role and permission matrix (server-side source of truth).
//
// The UI may hide actions by role, but authorization is always enforced in
// Postgres (RLS + RPC role checks) and in Edge Functions. This module is the
// single source of truth for the dashboard role matrix; privileged database
// RPCs enforce service-role + parameterized tenant scoping themselves (see
// supabase/migrations/20261126212000_melyqra_platform.sql).
//
// @typedef {'owner' | 'admin' | 'developer' | 'finance' | 'operations' | 'analyst'} MerchantRole


export const MERCHANT_ROLES = Object.freeze([
  'owner',
  'admin',
  'developer',
  'finance',
  'operations',
  'analyst',
])

export const PERMISSIONS = Object.freeze([
  'payments:read',
  'payments:write',
  'api_keys:manage',
  'api_keys:manage_test',
  'destinations:manage',
  'refunds:request',
  'refunds:approve',
  'refunds:execute',
  'settlements:read',
  'settlements:manage',
  'reports:read',
  'reports:export',
  'team:read',
  'team:manage',
  'team:invite',
  'webhooks:manage',
  'merchant:settings',
  'merchant:onboard',
  'audit:read',
])

// 'scoped' means the role may act only on test-environment resources
// (e.g. a developer may create test API keys but never live keys).
// 'approve' / 'initiate' split refund duties: operations initiates,
// finance approves, owner/admin may do both with step-up authentication.
const ROLE_PERMISSIONS = Object.freeze({
  owner: Object.freeze([
    'payments:read',
    'payments:write',
    'api_keys:manage',
    'destinations:manage',
    'refunds:request',
    'refunds:approve',
    'refunds:execute',
    'settlements:read',
    'settlements:manage',
    'reports:read',
    'reports:export',
    'team:read',
    'team:manage',
    'team:read',
    'team:invite',
    'webhooks:manage',
    'merchant:settings',
    'merchant:onboard',
    'audit:read',
  ]),
  admin: Object.freeze([
    'payments:read',
    'payments:write',
    'api_keys:manage',
    'destinations:manage',
    'refunds:request',
    'refunds:approve',
    'refunds:execute',
    'settlements:read',
    'settlements:manage',
    'reports:read',
    'reports:export',
    'team:invite',
    'webhooks:manage',
    'merchant:settings',
    'audit:read',
  ]),
  developer: Object.freeze(['payments:read', 'payments:write', 'api_keys:manage_test']),
  finance: Object.freeze([
    'payments:read',
    'refunds:approve',
    'settlements:read',
    'settlements:manage',
    'reports:read',
    'reports:export',
    'audit:read',
  ]),
  operations: Object.freeze([
    'payments:read',
    'payments:write',
    'refunds:request',
    'refunds:execute',
    'settlements:read',
    'reports:read',
    'audit:read',
  ]),
  analyst: Object.freeze(['payments:read', 'settlements:read', 'reports:read']),
})

export function isMerchantRole(role) {
  return MERCHANT_ROLES.includes(role)
}

export function permissionsForRole(role) {
  if (!isMerchantRole(role)) return Object.freeze([])
  return ROLE_PERMISSIONS[role]
}

export function can(role, permission) {
  if (!isMerchantRole(role) || !PERMISSIONS.includes(permission)) return false
  return ROLE_PERMISSIONS[role].includes(permission)
}

export class PermissionDeniedError extends Error {
  constructor(permission) {
    super(`permission denied: ${permission}`)
    this.name = 'PermissionDeniedError'
    this.permission = permission
  }
}

export function assertPermission(role, permission) {
  if (!can(role, permission)) throw new PermissionDeniedError(permission)
  return true
}

// API-key scopes are a separate, narrower axis from dashboard roles. A key
// must carry the exact scope for the operation; role permissions never widen
// what a key may do.
export const API_KEY_SCOPES = Object.freeze([
  'payments:read',
  'payments:write',
  'refunds:request',
  'webhooks:manage',
])

export function keyHasScope(scopes, scope) {
  return Array.isArray(scopes) && scopes.includes(scope)
}

// Live keys move real money: only api_keys:manage (owner/admin) may create or
// revoke them. api_keys:manage_test (developer) is limited to test keys.
// Unknown environments are denied.
export function canManageApiKeyEnvironment(role, environment) {
  if (environment === 'live') return can(role, 'api_keys:manage')
  if (environment === 'test') return can(role, 'api_keys:manage') || can(role, 'api_keys:manage_test')
  return false
}
