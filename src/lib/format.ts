// Display helpers shared by the dashboard views.
import { ApiError } from '../api'

export function money(amount: number, currency = 'KES') {
  return new Intl.NumberFormat('en-KE', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'no_membership') return 'Your account is not linked to a merchant workspace yet. If you were invited, sign in with the exact email address the invitation was sent to.'
    if (error.code === 'invalid_token' || error.code === 'not_signed_in') return 'Your session has ended. Sign in again.'
    if (error.code === 'already_a_member') return 'That email address is already an active member of this workspace.'
    if (error.code === 'member_not_found') return 'That member no longer exists. Refresh the list.'
    if (error.code === 'email_not_confirmed') return 'Confirm your email address before creating a workspace.'
    if (error.code === 'insufficient_permission') return 'Your role does not permit this action.'
    if (error.code === 'rate_limited') return 'Too many requests. Wait a minute and try again.'
    if (error.code === 'payment_intents_unavailable') return 'Payment collection is not switched on yet for this workspace.'
    if (error.code === 'invalid_payment_request') return 'Check the details: a Safaricom number (07…, 01… or 254…), an amount from KES 1 to 250,000, and a reference of up to 12 letters or numbers.'
    if (error.code === 'intent_unavailable') return 'That shortcode cannot take payments right now. Make sure it is active in Settings.'
    if (error.code === 'payment_not_found') return 'That payment no longer exists.'
    if (error.code === 'live_keys_require_owner_admin') return 'Only owners and admins can create or revoke live keys.'
    if (error.code === 'refund_execution_unavailable') return 'Refund execution is not enabled yet: M-Pesa reversals are not connected. The refund stays approved.'
    return error.code.replace(/_/g, ' ')
  }
  return 'Unexpected error.'
}
