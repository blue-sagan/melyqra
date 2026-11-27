// Browser Supabase client. Only the publishable (anon) key belongs here; it
// grants nothing beyond what RLS and the Edge Functions allow.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined

export const authConfigured = Boolean(url && key)

export const supabase: SupabaseClient | null = authConfigured
  ? createClient(url!, key!, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null

/** Fresh access token for Edge Function calls (supabase-js refreshes it when near expiry). */
export async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}

/** Absolute URL on this origin, used for e-mail and OAuth redirects. */
export function siteUrl(path: string): string {
  return new URL(path, window.location.origin).toString()
}
