ALTER TABLE public.escalation_contacts
  ADD COLUMN IF NOT EXISTS notify_push boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_email boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notify_whatsapp boolean NOT NULL DEFAULT false;

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS endpoint_ciphertext bytea,
  ADD COLUMN IF NOT EXISTS p256dh_ciphertext bytea,
  ADD COLUMN IF NOT EXISTS auth_secret_ciphertext bytea;

CREATE INDEX IF NOT EXISTS push_subscriptions_tenant_contact_idx
  ON public.push_subscriptions (tenant_id, contact_id);

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.escalation_contacts(id) ON DELETE SET NULL,
  push_subscription_id uuid REFERENCES public.push_subscriptions(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('web_push', 'email', 'whatsapp')),
  destination_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  provider_reference text,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_deliveries_once_per_destination
    UNIQUE (tenant_id, incident_id, channel, destination_key)
);

CREATE INDEX IF NOT EXISTS notification_deliveries_incident_idx
  ON public.notification_deliveries (tenant_id, incident_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notification_deliveries_retry_idx
  ON public.notification_deliveries (status, updated_at)
  WHERE status IN ('queued', 'failed');

ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'notification_deliveries'
      AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON public.notification_deliveries
      FOR ALL
      USING (tenant_id = app_current_tenant_id())
      WITH CHECK (tenant_id = app_current_tenant_id());
  END IF;
END
$$;

REVOKE ALL ON TABLE public.notification_deliveries FROM anon, authenticated, service_role;
