-- Cover foreign-key lookups used by notification cleanup and tenant/contact joins.
CREATE INDEX IF NOT EXISTS notification_deliveries_contact_fk_idx
  ON public.notification_deliveries (contact_id);

CREATE INDEX IF NOT EXISTS notification_deliveries_incident_fk_idx
  ON public.notification_deliveries (incident_id);

CREATE INDEX IF NOT EXISTS notification_deliveries_push_subscription_fk_idx
  ON public.notification_deliveries (push_subscription_id);

CREATE INDEX IF NOT EXISTS android_push_tokens_tenant_contact_fk_idx
  ON public.android_push_tokens (tenant_id, contact_id);
