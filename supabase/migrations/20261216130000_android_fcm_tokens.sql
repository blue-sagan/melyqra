-- Native Android FCM tokens are distinct from browser Web Push subscriptions.
CREATE TABLE IF NOT EXISTS public.android_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  token_hash text NOT NULL,
  token_ciphertext bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT android_push_tokens_tenant_token_unique UNIQUE (tenant_id, token_hash),
  CONSTRAINT android_push_tokens_contact_fk
    FOREIGN KEY (tenant_id, contact_id) REFERENCES public.escalation_contacts(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT android_push_tokens_site_fk
    FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS android_push_tokens_site_contact_idx
  ON public.android_push_tokens (tenant_id, site_id, contact_id);

ALTER TABLE public.android_push_tokens ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='android_push_tokens' AND policyname='tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON public.android_push_tokens
      FOR ALL USING (tenant_id = app_current_tenant_id())
      WITH CHECK (tenant_id = app_current_tenant_id());
  END IF;
END
$$;
REVOKE ALL ON TABLE public.android_push_tokens FROM anon, authenticated, service_role;

ALTER TABLE public.notification_deliveries
  DROP CONSTRAINT IF EXISTS notification_deliveries_channel_check;
ALTER TABLE public.notification_deliveries
  ADD CONSTRAINT notification_deliveries_channel_check
  CHECK (channel IN ('web_push', 'android_fcm', 'email', 'whatsapp'));
