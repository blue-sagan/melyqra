-- Reviewed locally against pg_indexes in the Melyqra production project.
-- Do not apply until a staging environment has validated this migration.
create index if not exists admin_users_merchant_id_idx
  on public.admin_users (merchant_id);

create index if not exists collections_destination_id_idx
  on public.collections (destination_id);

create index if not exists payments_destination_id_idx
  on public.payments (destination_id);

create index if not exists webhook_deliveries_payment_id_idx
  on public.webhook_deliveries (payment_id);
