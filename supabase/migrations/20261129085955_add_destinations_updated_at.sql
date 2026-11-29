-- The generic destinations_updated trigger calls set_updated_at(), which
-- writes NEW.updated_at. The column was missing, so any destination UPDATE
-- (including disabling a misconfigured shortcode) failed with 42703.
alter table public.destinations
  add column if not exists updated_at timestamptz not null default now();

update public.destinations
   set updated_at = coalesce(created_at, now())
 where updated_at is null;
