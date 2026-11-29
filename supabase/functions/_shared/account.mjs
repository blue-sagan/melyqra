// Self-service account deletion flow, kept free of Deno/Supabase imports so it
// can be unit-tested. The caller supplies the verified user and two effects.

/**
 * @param {{
 *   userId: string,
 *   email: string,
 *   confirm: unknown,
 *   deleteData: (userId: string, email: string) => Promise<{ workspace?: string }>,
 *   deleteAuthUser: (userId: string) => Promise<void>,
 * }} input
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
export async function deleteAccount({ userId, email, confirm, deleteData, deleteAuthUser }) {
  const expected = String(email ?? '').trim().toLowerCase()
  const typed = typeof confirm === 'string' ? confirm.trim().toLowerCase() : ''
  // Typed confirmation: the person must enter their own account email.
  if (!expected || typed !== expected) return { status: 422, body: { error: 'confirmation_mismatch' } }

  let result
  try {
    result = await deleteData(userId, expected)
  } catch (error) {
    const message = String(/** @type {any} */ (error)?.message ?? '')
    if (/workspace_has_members/.test(message)) return { status: 409, body: { error: 'workspace_has_members' } }
    return { status: 503, body: { error: 'deletion_failed' } }
  }

  try {
    await deleteAuthUser(userId)
  } catch {
    // Workspace access is already gone; the login itself still exists. Report
    // it so the user can retry (the data step is idempotent).
    return { status: 503, body: { error: 'auth_deletion_failed' } }
  }
  return { status: 200, body: { deleted: true, workspace: result?.workspace ?? 'none' } }
}
