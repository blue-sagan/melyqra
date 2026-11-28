// Browser Supabase client. Only the publishable (anon) key belongs here; it
// grants nothing beyond what RLS and the Edge Functions allow.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from './public-config'

// Build variables win; the committed public defaults keep production sign-in
// working when the host forgets to pass them to the build.
export const supabaseUrl: string = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) || PUBLIC_SUPABASE_URL).replace(/\/+$/, '')
export const supabasePublishableKey: string = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined) || PUBLIC_SUPABASE_PUBLISHABLE_KEY
const url = supabaseUrl
const key = supabasePublishableKey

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

/**
 * Whether an OAuth provider is switched on in Supabase Auth. Reads the public
 * /auth/v1/settings document. Returns null when it cannot be determined (network
 * error), so callers can fall back to trying the redirect.
 */
export async function oauthProviderEnabled(provider: string): Promise<boolean | null> {
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: supabasePublishableKey } })
    if (!response.ok) return null
    const settings = await response.json() as { external?: Record<string, unknown> }
    const value = settings.external?.[provider]
    return typeof value === 'boolean' ? value : null
  } catch {
    return null
  }
}
