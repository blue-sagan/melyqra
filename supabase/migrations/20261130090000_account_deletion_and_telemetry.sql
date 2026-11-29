-- Account deletion + first-party analytics and error tracking.
--
-- 1. delete_account_data(user, email): removes a person's workspace access and,
--    when they are the last member, closes (or fully deletes) the workspace.
--    Payment records are retained because merchants must keep transaction
--    records (Kenya: Tax Procedures Act, 5 years); everything else that
--    identifies the person goes. The edge function `account` then deletes the
--    Supabase Auth user (sessions, identities, MFA factors cascade).
-- 2. analytics_events / client_errors: written only by the `telemetry` edge
--    function (service role). No cookies, no IP addresses, no user ids, no
--    third-party trackers. Retention: analytics 13 months, errors 90 days.

-- ── Workspace status: allow 'closed' ────────────────────────────────────────
alter table public.merchants drop constraint if exists merchants_status_check;
alter table public.merchants
  add constraint merchants_status_check check (status = any (array['active'::text, 'suspended'::text, 'closed'::text]));

-- ── Account deletion ────────────────────────────────────────────────────────
create or replace function public.delete_account_data(p_user_id uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_membership record;
  v_other_owners integer := 0;
  v_other_members integer := 0;
  v_has_records boolean := false;
  v_workspace text := 'none';
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'user id required' using errcode = '22023';
  end if;

  select mm.id, mm.merchant_id, mm.role
    into v_membership
    from public.merchant_memberships mm
   where mm.user_id = p_user_id and mm.status in ('active', 'suspended')
   order by (mm.role = 'owner') desc, mm.created_at
   limit 1
   for update;

  if found then
    v_workspace := 'left';
    -- Serialise against concurrent membership changes in this workspace.
    perform 1 from public.merchants m where m.id = v_membership.merchant_id for update;

    if v_membership.role = 'owner' then
      select count(*) filter (where mm.role = 'owner' and mm.status = 'active'),
             count(*) filter (where mm.status in ('active', 'suspended', 'invited'))
        into v_other_owners, v_other_members
        from public.merchant_memberships mm
       where mm.merchant_id = v_membership.merchant_id
         and mm.id <> v_membership.id;

      if v_other_owners = 0 and v_other_members > 0 then
        -- Never strand a team without an owner.
        raise exception 'workspace_has_members' using errcode = 'P0001';
      end if;

      if v_other_owners = 0 then
        v_has_records := exists (select 1 from public.payments where merchant_id = v_membership.merchant_id)
          or exists (select 1 from public.checkout_sessions where merchant_id = v_membership.merchant_id)
          or exists (select 1 from public.refunds where merchant_id = v_membership.merchant_id)
          or exists (select 1 from public.settlements where merchant_id = v_membership.merchant_id)
          or exists (select 1 from public.payment_events where merchant_id = v_membership.merchant_id)
          or exists (select 1 from public.payment_provider_jobs where merchant_id = v_membership.merchant_id);

        if v_has_records then
          -- Keep the payment ledger; switch everything else off and erase secrets.
          update public.api_keys set revoked_at = now()
           where merchant_id = v_membership.merchant_id and revoked_at is null;
          update public.destinations
             set status = 'disabled', passkey_encrypted = 'erased', updated_at = now()
           where merchant_id = v_membership.merchant_id;
          update public.merchants
             set status = 'closed', webhook_url = null, signing_secret_encrypted = 'erased', updated_at = now()
           where id = v_membership.merchant_id;
          delete from public.merchant_memberships
           where merchant_id = v_membership.merchant_id and id <> v_membership.id;
          v_workspace := 'closed';
        else
          -- Nothing to retain: remove the workspace entirely (keys, destinations,
          -- memberships, webhook deliveries and collections cascade).
          perform public.append_audit_log(v_membership.merchant_id, p_user_id::text, 'account.deleted',
            jsonb_build_object('workspace', 'deleted'));
          delete from public.merchants where id = v_membership.merchant_id;
          v_workspace := 'deleted';
        end if;
      end if;
    end if;

    if v_workspace <> 'deleted' then
      perform public.append_audit_log(v_membership.merchant_id, p_user_id::text, 'account.deleted',
        jsonb_build_object('workspace', v_workspace, 'role', v_membership.role));
    end if;
  end if;

  -- The person's own membership rows (any workspace, any status) and any
  -- pending invitations addressed to their email.
  delete from public.merchant_memberships where user_id = p_user_id;
  if v_email <> '' then
    delete from public.merchant_memberships where status = 'invited' and email = v_email;
  end if;
  delete from public.admin_users where id = p_user_id;

  return jsonb_build_object('deleted', true, 'workspace', v_workspace);
end;
$function$;

revoke all on function public.delete_account_data(uuid, text) from public, anon, authenticated;
grant execute on function public.delete_account_data(uuid, text) to service_role;

-- What deleting this account would do, so the UI can explain it up front.
create or replace function public.account_deletion_preview(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_membership record;
  v_other_owners integer := 0;
  v_other_members integer := 0;
  v_has_records boolean := false;
  v_outcome text := 'none';
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select mm.merchant_id, mm.role, m.name
    into v_membership
    from public.merchant_memberships mm
    join public.merchants m on m.id = mm.merchant_id
   where mm.user_id = p_user_id and mm.status in ('active', 'suspended')
   order by (mm.role = 'owner') desc, mm.created_at
   limit 1;
  if not found then
    return jsonb_build_object('outcome', 'none');
  end if;
  if v_membership.role <> 'owner' then
    v_outcome := 'leave';
  else
    select count(*) filter (where mm.role = 'owner' and mm.status = 'active' and mm.user_id is distinct from p_user_id),
           count(*) filter (where mm.status in ('active', 'suspended', 'invited') and mm.user_id is distinct from p_user_id)
      into v_other_owners, v_other_members
      from public.merchant_memberships mm
     where mm.merchant_id = v_membership.merchant_id;
    if v_other_owners > 0 then
      v_outcome := 'leave';
    elsif v_other_members > 0 then
      v_outcome := 'blocked';
    else
      v_has_records := exists (select 1 from public.payments where merchant_id = v_membership.merchant_id)
        or exists (select 1 from public.checkout_sessions where merchant_id = v_membership.merchant_id)
        or exists (select 1 from public.refunds where merchant_id = v_membership.merchant_id)
        or exists (select 1 from public.settlements where merchant_id = v_membership.merchant_id);
      v_outcome := case when v_has_records then 'close' else 'delete' end;
    end if;
  end if;
  return jsonb_build_object('outcome', v_outcome, 'workspace', v_membership.name, 'role', v_membership.role, 'other_members', v_other_members);
end;
$function$;

revoke all on function public.account_deletion_preview(uuid) from public, anon, authenticated;
grant execute on function public.account_deletion_preview(uuid) to service_role;

-- ── First-party analytics ───────────────────────────────────────────────────
create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null check (event ~ '^[a-z][a-z0-9_]{1,39}$'),
  path text not null check (char_length(path) between 1 and 200),
  referrer_host text check (referrer_host is null or char_length(referrer_host) <= 120),
  utm_source text check (utm_source is null or char_length(utm_source) <= 60),
  device text not null check (device in ('mobile', 'tablet', 'desktop', 'app-android', 'app-ios', 'app-windows')),
  session_id text not null check (session_id ~ '^[A-Za-z0-9_-]{8,40}$')
);
create index if not exists analytics_events_created_at_idx on public.analytics_events (created_at);
create index if not exists analytics_events_event_created_idx on public.analytics_events (event, created_at);
alter table public.analytics_events enable row level security;
revoke all on public.analytics_events from anon, authenticated;

-- ── First-party error tracking ──────────────────────────────────────────────
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{16,64}$'),
  kind text not null check (kind in ('error', 'unhandledrejection', 'react')),
  message text not null check (char_length(message) between 1 and 500),
  stack text check (stack is null or char_length(stack) <= 4000),
  path text not null check (char_length(path) between 1 and 200),
  release text check (release is null or char_length(release) <= 40),
  device text not null check (device in ('mobile', 'tablet', 'desktop', 'app-android', 'app-ios', 'app-windows')),
  browser text check (browser is null or char_length(browser) <= 60)
);
create index if not exists client_errors_created_at_idx on public.client_errors (created_at);
create index if not exists client_errors_fingerprint_idx on public.client_errors (fingerprint, created_at);
alter table public.client_errors enable row level security;
revoke all on public.client_errors from anon, authenticated;

-- Readable summaries for the Supabase SQL editor / dashboard (service role only).
create or replace view public.analytics_daily with (security_invoker = true) as
  select date_trunc('day', created_at)::date as day,
         event,
         device,
         count(*) as events,
         count(distinct session_id) as sessions
    from public.analytics_events
   group by 1, 2, 3;
revoke all on public.analytics_daily from anon, authenticated;

create or replace view public.client_error_summary with (security_invoker = true) as
  select fingerprint,
         min(message) as message,
         min(kind) as kind,
         count(*) as occurrences,
         count(distinct path) as pages,
         max(release) as latest_release,
         min(created_at) as first_seen,
         max(created_at) as last_seen
    from public.client_errors
   where created_at > now() - interval '30 days'
   group by fingerprint;
revoke all on public.client_error_summary from anon, authenticated;

-- ── Retention ───────────────────────────────────────────────────────────────
create or replace function public.prune_telemetry()
returns void
language sql
security definer
set search_path to ''
as $function$
  delete from public.analytics_events where created_at < now() - interval '13 months';
  delete from public.client_errors where created_at < now() - interval '90 days';
$function$;
revoke all on function public.prune_telemetry() from public, anon, authenticated;

do $do$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'melyqra-prune-telemetry';
    perform cron.schedule('melyqra-prune-telemetry', '17 3 * * *', 'select public.prune_telemetry()');
  end if;
end;
$do$;
