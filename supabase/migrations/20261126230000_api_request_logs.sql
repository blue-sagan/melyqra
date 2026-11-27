-- API request log: one row per merchant-API request (payment-intents).
-- Write-once: no UPDATE/DELETE grants exist for any role; retention is
-- handled by a periodic table-owner cleanup job outside this migration
-- (service_role has no DELETE grant; see 20261126233000_privilege_hardening).
create table if not exists public.api_request_logs (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null,
  api_key_id uuid,
  endpoint text not null,
  method text not null,
  status_code integer not null,
  request_id text,
  latency_ms integer,
  created_at timestamptz not null default now(),
  constraint api_request_logs_status_check check (status_code between 100 and 599),
  constraint api_request_logs_method_check check (method in ('GET','POST','PUT','PATCH','DELETE','OPTIONS'))
);

create index if not exists api_request_logs_merchant_created_idx
  on public.api_request_logs (merchant_id, created_at desc);

alter table public.api_request_logs enable row level security;

revoke all on table public.api_request_logs from public, anon, authenticated;
grant select, insert on table public.api_request_logs to service_role;
