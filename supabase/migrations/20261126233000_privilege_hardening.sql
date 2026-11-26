-- Privilege hardening.
--
-- Background: Supabase's default privileges grant ALL (including TRUNCATE)
-- on every public table to anon, authenticated and service_role. Melyqra's
-- browser never touches tables directly (all access goes through Edge
-- Functions using the service role), and every RLS policy is SELECT-only.
-- The write grants were therefore pure attack surface; TRUNCATE in particular
-- is not subject to RLS and does not fire row-level append-only triggers.
--
-- This migration:
--   1. Removes every privilege from anon on public tables.
--   2. Leaves authenticated with SELECT only (governed by the existing
--      merchant_select_* RLS policies).
--   3. Makes the evidence tables (payment_events, audit_logs,
--      api_request_logs) genuinely append-only for service_role too:
--      INSERT + SELECT only, no UPDATE/DELETE/TRUNCATE.
--   4. Adds row-level append-only triggers to audit_logs and api_request_logs
--      (payment_events already has them) as a second layer that also binds
--      table owners and SECURITY DEFINER functions.
--   5. Changes default privileges so future tables created by postgres do not
--      re-introduce anon/authenticated write grants.
-- Idempotent: safe to re-apply.

do $$
declare t record;
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('revoke all on table public.%I from anon', t.relname);
    execute format('revoke insert, update, delete, truncate, references, trigger on table public.%I from authenticated', t.relname);
  end loop;
end $$;

revoke update, delete, truncate, references, trigger on table public.payment_events from service_role;
revoke update, delete, truncate, references, trigger on table public.audit_logs from service_role;
revoke update, delete, truncate, references, trigger on table public.api_request_logs from service_role;
grant select, insert on table public.payment_events to service_role;
grant select, insert on table public.audit_logs to service_role;
grant select, insert on table public.api_request_logs to service_role;

create or replace function public.reject_append_only_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only (% rejected)', tg_table_name, tg_op
    using errcode = 'P0001';
end;
$$;

revoke all on function public.reject_append_only_mutation() from public, anon, authenticated;

drop trigger if exists audit_logs_no_update on public.audit_logs;
create trigger audit_logs_no_update
  before update on public.audit_logs
  for each row execute function public.reject_append_only_mutation();
drop trigger if exists audit_logs_no_delete on public.audit_logs;
create trigger audit_logs_no_delete
  before delete on public.audit_logs
  for each row execute function public.reject_append_only_mutation();

drop trigger if exists api_request_logs_no_update on public.api_request_logs;
create trigger api_request_logs_no_update
  before update on public.api_request_logs
  for each row execute function public.reject_append_only_mutation();

-- api_request_logs DELETE is intentionally NOT trigger-blocked: retention
-- cleanup runs as the table owner. service_role still has no DELETE grant.

alter default privileges for role postgres in schema public
  revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate, references, trigger on tables from authenticated;
