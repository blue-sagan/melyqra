// Public, browser-safe Supabase settings for the production Melyqra Pay project.
//
// These two values are PUBLIC by design: the project URL and the publishable key
// ship to every visitor's browser, and on their own grant nothing beyond what
// Row Level Security and the Edge Functions allow. They are committed so the
// sign-in page works even when the hosting provider's build variables are
// missing or set in the wrong place. VITE_SUPABASE_URL /
// VITE_SUPABASE_PUBLISHABLE_KEY still override them (e.g. in .env.local).
//
// NEVER put a secret key (sb_secret_…), the service_role JWT, a Daraja
// credential or any signing secret here. src/public-config.test.mjs enforces it.
export const PUBLIC_SUPABASE_URL = 'https://wmtnqtyigmlcahjckpup.supabase.co'
export const PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_zdEfD1kqEZkM16pm--IAaw_pxp2QtH-'
