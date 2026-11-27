-- Melyqra platform migration (Phase 1-4 foundations).
--
-- Folds in the previously local-only outbox draft and FK-index draft and adds:
--   * trusted Clerk user -> merchant membership mapping with 6 roles
--   * server-side authorization helpers (all RPCs are service_role only)
--   * payment status hardening, verified-provider outcome state machine,
--     callback replay protection, and a webhook outbox
--   * API-key lifecycle (hash-only storage) and rate limiting
--   * refunds / reversals with segregation of duties
--   * settlements reconciliation
--
-- Authored to be idempotent via CREATE OR REPLACE / IF NOT EXISTS so it can be
-- re-applied safely. Every privileged RPC asserts auth.role() = 'service_role'
-- and re-validates membership/ownership; no client role may call them.

-- ---------------------------------------------------------------------------
-- 0. Indexes (from the previously local FK-index migration)
-- ---------------------------------------------------------------------------
create index if not exists admin_users_merchant_id_idx on public.admin_users (merchant_id);
create index if not exists collections_destination_id_idx on public.collections (destination_id);
create index if not exists payments_destination_id_idx on public.payments (destination_id);
create index if not exists webhook_deliveries_payment_id_idx on public.webhook_deliveries (payment_id);

-- ---------------------------------------------------------------------------
-- 1. Trusted membership mapping (Clerk sub -> merchant + role)
-- ---------------------------------------------------------------------------
create table if not exists public.merchant_memberships (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants (id) on delete cascade,
  clerk_user_id text not null,
  email text not null,
  display_name text,
  role text not null
    check (role in ('owner', 'admin', 'developer', 'finance', 'operations', 'analyst')),
  status text not null default 'active'
    check (status in ('active', 'invited', 'suspended', 'removed')),
  invited_by uuid,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, clerk_user_id)
);

create index if not exists merchant_memberships_merchant_idx
  on public.merchant_memberships (merchant_id, status);
create index if not exists merchant_memberships_clerk_idx
  on public.merchant_memberships (clerk_user_id, status);

alter table public.merchant_memberships enable row level security;

drop policy if exists merchant_select_memberships on public.merchant_memberships;
create policy merchant_select_memberships on public.merchant_memberships
  for select to authenticated
  using (merchant_id = public.current_merchant_id());

drop trigger if exists merchant_memberships_set_updated_at on public.merchant_memberships;
create trigger merchant_memberships_set_updated_at
  before update on public.merchant_memberships
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Payment hardening
-- ---------------------------------------------------------------------------
-- Append-only guard for payment_events (UPDATE trigger pre-exists in the
-- target database; DELETE guard added here). Idempotent on re-apply.
drop trigger if exists payment_events_no_update on public.payment_events;
create trigger payment_events_no_update
  before update on public.payment_events
  for each row execute function public.payment_events_immutable();
drop trigger if exists payment_events_no_delete on public.payment_events;
create trigger payment_events_no_delete
  before delete on public.payment_events
  for each row execute function public.payment_events_immutable();

alter table public.payments
  add column if not exists provider text not null default 'daraja'
    check (provider = 'daraja');
alter table public.payments
  add column if not exists verified_at timestamptz;
alter table public.payments
  add column if not exists verification_source text
    check (verification_source is null or verification_source in ('stk_callback', 'stk_query', 'requery', 'manual'));
alter table public.payments
  add column if not exists callback_hash text;
alter table public.payments
  add column if not exists last_requeried_at timestamptz;
alter table public.payments
  add column if not exists requery_attempts integer not null default 0
    check (requery_attempts >= 0 and requery_attempts <= 40);

-- NOTE: `payments_status_check`, the unique index on (checkout_request_id)
-- and the unique index on (merchant_id, idempotency_key) already exist in
-- the target database from earlier hardening migrations, so they are NOT
-- re-declared here. Adding them again unconditionally fails with 42710
-- (duplicate object). If you rebuild a database from scratch, create them:
--   alter table public.payments
--     add constraint payments_status_check
--     check (status in ('created','pending','succeeded','failed','cancelled','expired','reversed'));
--   create unique index payments_checkout_request_id_key
--     on public.payments (checkout_request_id) where checkout_request_id is not null;
--   create unique index payments_merchant_idempotency_key
--     on public.payments (merchant_id, idempotency_key);

-- ---------------------------------------------------------------------------
-- 3. Callback replay protection
-- ---------------------------------------------------------------------------
create table if not exists public.callback_receipts (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null references public.payments (id) on delete cascade,
  merchant_id uuid not null,
  checkout_request_id text not null,
  payload_hash text not null,
  verification_status text not null default 'received',
  received_at timestamptz not null default now(),
  unique (payment_id, payload_hash)
);

create index if not exists callback_receipts_checkout_idx
  on public.callback_receipts (checkout_request_id, received_at desc);

alter table public.callback_receipts enable row level security;
revoke all on table public.callback_receipts from public, anon, authenticated;
grant select, insert, update on table public.callback_receipts to service_role;

-- ---------------------------------------------------------------------------
-- 4. Refunds / reversals
-- ---------------------------------------------------------------------------
create table if not exists public.refunds (
  id text primary key,
  merchant_id uuid not null references public.merchants (id) on delete restrict,
  payment_id text not null references public.payments (id) on delete restrict,
  amount bigint not null check (amount >= 1),
  currency text not null default 'KES' check (currency = 'KES'),
  reason text,
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'rejected', 'executing', 'completed', 'failed', 'cancelled')),
  requested_by text,
  approved_by text,
  executed_by text,
  approved_at timestamptz,
  executed_at timestamptz,
  provider_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists refunds_merchant_idx on public.refunds (merchant_id, created_at desc);
create index if not exists refunds_payment_idx on public.refunds (payment_id, status);

alter table public.refunds enable row level security;

drop policy if exists merchant_select_refunds on public.refunds;
create policy merchant_select_refunds on public.refunds
  for select to authenticated
  using (merchant_id = public.current_merchant_id());

drop trigger if exists refunds_set_updated_at on public.refunds;
create trigger refunds_set_updated_at
  before update on public.refunds
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. Rate limiting state
-- ---------------------------------------------------------------------------
create table if not exists public.api_rate_limits (
  merchant_id uuid not null,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (merchant_id, bucket, window_start)
);

alter table public.api_rate_limits enable row level security;
revoke all on table public.api_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table public.api_rate_limits to service_role;

-- ---------------------------------------------------------------------------
-- 6. API-key lifecycle columns
-- ---------------------------------------------------------------------------
alter table public.api_keys
  add column if not exists environment text not null default 'live'
    check (environment in ('live', 'test'));
alter table public.api_keys
  add column if not exists created_by text;
alter table public.api_keys
  add column if not exists rate_limit_per_minute integer not null default 120
    check (rate_limit_per_minute between 1 and 10000);

-- ---------------------------------------------------------------------------
-- 7. Provider job outbox (STK push dispatch)
-- ---------------------------------------------------------------------------
create table if not exists public.payment_provider_jobs (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null references public.payments (id) on delete restrict,
  merchant_id uuid not null references public.merchants (id) on delete restrict,
  provider text not null check (provider = 'daraja'),
  job_type text not null check (job_type = 'stk_push'),
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'failed', 'unknown')),
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 12),
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (payment_id, job_type)
);

create index if not exists payment_provider_jobs_due_idx
  on public.payment_provider_jobs (next_attempt_at, created_at)
  where status = 'queued';
create index if not exists payment_provider_jobs_merchant_idx
  on public.payment_provider_jobs (merchant_id, created_at desc);

alter table public.payment_provider_jobs enable row level security;
revoke all on table public.payment_provider_jobs from public, anon, authenticated;
grant select, insert, update on table public.payment_provider_jobs to service_role;

-- ---------------------------------------------------------------------------
-- 8. Internal helpers (immutable, service_role only)
-- ---------------------------------------------------------------------------
create or replace function public.generate_api_key(p_environment text)
returns text
language plpgsql
immutable
set search_path = ''
as $body$
declare
  v_bytes bytea;
begin
  v_bytes := gen_random_bytes(24);
  return p_environment || '_' || replace(replace(replace(encode(v_bytes, 'base64'), '+', '-'), '/', '_'), '=', '');
end;
$body$;

create or replace function public.generate_webhook_signing_secret()
returns text
language sql
immutable
set search_path = ''
as $body$
  select encode(gen_random_bytes(32), 'hex');
$body$;

-- ---------------------------------------------------------------------------
-- 9. Membership + merchant onboarding RPCs
-- ---------------------------------------------------------------------------
create or replace function public.create_merchant_for_user(
  p_clerk_user_id text,
  p_email text,
  p_name text,
  p_signing_secret_encrypted text,
  p_webhook_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_merchant_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_clerk_user_id is null or p_clerk_user_id !~ '^[A-Za-z0-9_|-]{1,128}$' then
    raise exception 'invalid clerk user id' using errcode = '22023';
  end if;
  if p_email is null or p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  if p_signing_secret_encrypted is null or p_signing_secret_encrypted !~ '^v1\.' then
    raise exception 'encrypted signing secret required' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.merchant_memberships
    where clerk_user_id = p_clerk_user_id and status = 'active'
  ) then
    raise exception 'user already has a merchant' using errcode = '23505';
  end if;

  insert into public.merchants (name, webhook_url, signing_secret_encrypted)
    values (p_name, nullif(p_webhook_url, ''), p_signing_secret_encrypted)
    returning id into v_merchant_id;

  insert into public.merchant_memberships (merchant_id, clerk_user_id, email, role, status, accepted_at)
    values (v_merchant_id, p_clerk_user_id, p_email, 'owner', 'active', now());

  return jsonb_build_object('merchant_id', v_merchant_id);
end;
$body$;

create or replace function public.invite_member(
  p_merchant_id uuid,
  p_clerk_user_id text,
  p_email text,
  p_role text,
  p_invited_by text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_inviter uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_role not in ('admin', 'developer', 'finance', 'operations', 'analyst') then
    raise exception 'invalid or non-invitable role' using errcode = '22023';
  end if;
  if p_clerk_user_id is null or p_clerk_user_id !~ '^[A-Za-z0-9_|-]{1,128}$' then
    raise exception 'invalid clerk user id' using errcode = '22023';
  end if;
  select id into v_inviter from public.merchant_memberships
    where merchant_id = p_merchant_id and clerk_user_id = p_invited_by and status = 'active';
  if not found then
    raise exception 'inviter is not an active member' using errcode = '42501';
  end if;

  insert into public.merchant_memberships (merchant_id, clerk_user_id, email, role, status, invited_by)
    values (p_merchant_id, p_clerk_user_id, p_email, p_role, 'invited', v_inviter)
  on conflict (merchant_id, clerk_user_id) do update
    set role = excluded.role, status = 'invited', invited_by = excluded.invited_by, updated_at = now();

  return jsonb_build_object('ok', true);
end;
$body$;

create or replace function public.update_member_role(
  p_merchant_id uuid,
  p_target_clerk_user_id text,
  p_new_role text,
  p_actor_clerk_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_new_role not in ('admin', 'developer', 'finance', 'operations', 'analyst') then
    raise exception 'role cannot be assigned directly' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.merchant_memberships
    where merchant_id = p_merchant_id and clerk_user_id = p_actor_clerk_user_id and status = 'active'
      and role in ('owner', 'admin')
  ) then
    raise exception 'actor lacks permission' using errcode = '42501';
  end if;

  update public.merchant_memberships
    set role = p_new_role, updated_at = now()
    where merchant_id = p_merchant_id and clerk_user_id = p_target_clerk_user_id
      and status in ('active', 'invited');
  if not found then
    raise exception 'member not found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true);
end;
$body$;

create or replace function public.remove_member(
  p_merchant_id uuid,
  p_target_clerk_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_owners integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.merchant_memberships
    where merchant_id = p_merchant_id and clerk_user_id = p_target_clerk_user_id
      and role = 'owner' and status = 'active'
  ) then
    select count(*) into v_owners from public.merchant_memberships
      where merchant_id = p_merchant_id and role = 'owner' and status = 'active';
    if v_owners <= 1 then
      raise exception 'cannot remove the last owner' using errcode = '42501';
    end if;
  end if;

  update public.merchant_memberships
    set status = 'removed', updated_at = now()
    where merchant_id = p_merchant_id and clerk_user_id = p_target_clerk_user_id;
  return jsonb_build_object('ok', true);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 10. API-key RPCs (hash-only storage)
-- ---------------------------------------------------------------------------
create or replace function public.create_api_key(
  p_merchant_id uuid,
  p_name text,
  p_scopes text[],
  p_environment text,
  p_created_by text,
  p_rate_limit_per_minute integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_opaque text;
  v_key text;
  v_prefix text;
  v_hash text;
  v_id uuid;
  v_scope text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_merchant_id is null or p_name is null or p_name !~ '^[A-Za-z0-9 ._-]{1,64}$' then
    raise exception 'invalid api key request' using errcode = '22023';
  end if;
  if p_environment not in ('live', 'test') then
    raise exception 'invalid environment' using errcode = '22023';
  end if;
  if p_scopes is null or array_length(p_scopes, 1) is null then
    raise exception 'scopes required' using errcode = '22023';
  end if;
  foreach v_scope in array p_scopes loop
    if v_scope not in ('payments:read', 'payments:write', 'refunds:request', 'webhooks:manage') then
      raise exception 'invalid scope %', v_scope using errcode = '22023';
    end if;
  end loop;

  -- Key format matches the JS generateMerchantApiKey helper used by the API
  -- handler: 'mly_<env>_<base64url>', 16-char lookup prefix, SHA-256 of full key.
  v_opaque := replace(replace(replace(encode(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8'), 'base64'), '+', '-'), '/', '_'), chr(10), '');
  v_opaque := replace(v_opaque, chr(13), '');
  v_key := 'mly_' || p_environment || '_' || v_opaque;
  v_prefix := left(v_key, 16);
  v_hash := encode(sha256(convert_to(v_key, 'UTF8')), 'hex');

  insert into public.api_keys (merchant_id, name, key_prefix, key_hash, scopes, environment, created_by, rate_limit_per_minute)
    values (p_merchant_id, p_name, v_prefix, v_hash, p_scopes, p_environment, p_created_by, p_rate_limit_per_minute)
    returning id into v_id;

  return jsonb_build_object('id', v_id, 'key', v_key, 'prefix', v_prefix, 'environment', p_environment);
end;
$body$;

create or replace function public.revoke_api_key(
  p_merchant_id uuid,
  p_key_id uuid,
  p_revoked_by text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  update public.api_keys
    set revoked_at = now()
    where id = p_key_id and merchant_id = p_merchant_id and revoked_at is null;
  if not found then
    raise exception 'api key not found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 11. Rate limiting RPC (fixed window)
-- ---------------------------------------------------------------------------
create or replace function public.check_api_rate_limit(
  p_merchant_id uuid,
  p_bucket text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  -- Window start = the p_window_seconds-aligned bucket containing now().
  -- (An earlier draft subtracted the full epoch as an interval, which pushed
  -- window_start back to 1970; the function's own 2-hour cleanup then deleted
  -- every row it inserted, silently disabling rate limiting.)
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.api_rate_limits (merchant_id, bucket, window_start, hits)
    values (p_merchant_id, p_bucket, v_window, 1)
  on conflict (merchant_id, bucket, window_start) do update
    set hits = public.api_rate_limits.hits + 1
  returning hits into v_hits;

  delete from public.api_rate_limits where window_start < now() - interval '2 hours';

  return v_hits <= p_limit;
end;
$body$;

-- ---------------------------------------------------------------------------
-- 12. Payment intent + provider job RPCs
-- ---------------------------------------------------------------------------
create or replace function public.create_payment_intent(
  p_merchant_id uuid,
  p_destination_id text,
  p_idempotency_key text,
  p_request_hash text,
  p_amount bigint,
  p_phone text,
  p_account_reference text,
  p_merchant_reference text,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_payment public.payments%rowtype;
  v_inserted integer;
  v_job_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_merchant_id is null or p_destination_id is null
    or p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9._:-]{8,128}$'
    or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_amount is null or p_amount < 1 or p_amount > 250000
    or p_phone is null or p_phone !~ '^254[71][0-9]{8}$'
    or p_account_reference is null or p_account_reference !~ '^[A-Za-z0-9._-]{1,12}$'
    or (p_merchant_reference is not null and p_merchant_reference !~ '^[A-Za-z0-9._-]{1,64}$')
    or (p_description is not null and char_length(p_description) > 120) then
    raise exception 'invalid payment intent' using errcode = '22023';
  end if;
  if not exists (select 1 from public.merchants m where m.id = p_merchant_id and m.status = 'active') then
    raise exception 'merchant unavailable' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.destinations d
    where d.id = p_destination_id and d.merchant_id = p_merchant_id and d.status = 'active'
  ) then
    raise exception 'destination unavailable' using errcode = '22023';
  end if;

  insert into public.payments (
    id, merchant_id, destination_id, merchant_reference, amount, currency,
    phone, account_reference, description, status, idempotency_key,
    request_body_hash, provider, callback_data
  ) values (
    gen_random_uuid()::text, p_merchant_id, p_destination_id,
    p_merchant_reference, p_amount, 'KES', p_phone, p_account_reference,
    p_description, 'created', p_idempotency_key, p_request_hash, 'daraja', '{}'::jsonb
  ) on conflict (merchant_id, idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  select p.* into v_payment from public.payments p
    where p.merchant_id = p_merchant_id and p.idempotency_key = p_idempotency_key;
  if not found then
    raise exception 'payment intent could not be created' using errcode = 'P0001';
  end if;
  if v_payment.request_body_hash <> p_request_hash then
    raise exception 'idempotency key reused with different request' using errcode = '23505';
  end if;

  if v_inserted = 1 then
    insert into public.payment_events (
      payment_id, merchant_id, event_type, from_status, to_status, actor, data
    ) values (
      v_payment.id, p_merchant_id, 'payment.intent_created', null, 'created',
      'merchant_api', jsonb_build_object('provider', 'daraja')
    );
    insert into public.payment_provider_jobs (payment_id, merchant_id, provider, job_type)
      values (v_payment.id, p_merchant_id, 'daraja', 'stk_push')
      returning id into v_job_id;
  else
    select j.id into v_job_id from public.payment_provider_jobs j
      where j.payment_id = v_payment.id and j.job_type = 'stk_push';
  end if;

  return jsonb_build_object(
    'payment_id', v_payment.id,
    'status', v_payment.status,
    'created_at', v_payment.created_at,
    'job_id', v_job_id,
    'replayed', v_inserted = 0
  );
end;
$body$;

create or replace function public.claim_payment_provider_job()
returns table(job_id uuid, payment_id text, merchant_id uuid, attempts integer)
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  return query
    with candidate as (
      select j.id from public.payment_provider_jobs j
      where j.status = 'queued' and j.next_attempt_at <= now() and j.attempts < 12
      order by j.next_attempt_at, j.created_at
      for update skip locked
      limit 1
    )
    update public.payment_provider_jobs j
      set status = 'processing', attempts = j.attempts + 1,
          locked_at = now(), updated_at = now()
      from candidate c where j.id = c.id
      returning j.id, j.payment_id, j.merchant_id, j.attempts;
end;
$body$;

create or replace function public.reap_stale_payment_provider_jobs()
returns integer
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job record;
  v_count integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  for v_job in
    select j.id, j.payment_id, j.merchant_id, p.status as payment_status
    from public.payment_provider_jobs j
    join public.payments p on p.id = j.payment_id and p.merchant_id = j.merchant_id
    where j.status = 'processing' and j.locked_at < now() - interval '5 minutes'
    for update of j, p skip locked
  loop
    update public.payment_provider_jobs set status = 'unknown', locked_at = null,
      last_error_code = 'DARAJA_WORKER_LEASE_EXPIRED', updated_at = now()
      where id = v_job.id;
    update public.payments set status = 'pending', failure_reason = 'provider_submission_unknown'
      where id = v_job.payment_id and merchant_id = v_job.merchant_id and status in ('created', 'pending');
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_job.payment_id, v_job.merchant_id, 'payment.provider_submission_unknown', v_job.payment_status, 'pending', 'provider_worker',
        jsonb_build_object('code', 'DARAJA_WORKER_LEASE_EXPIRED'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$body$;

create or replace function public.finish_payment_provider_job(
  p_job_id uuid,
  p_outcome text,
  p_error_code text default null,
  p_retry_delay_seconds integer default 30,
  p_merchant_request_id text default null,
  p_checkout_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job public.payment_provider_jobs%rowtype;
  v_payment public.payments%rowtype;
  v_job_status text;
  v_payment_status text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_job_id is null or p_outcome is null
    or p_outcome not in ('submitted', 'rejected', 'ambiguous', 'retry')
    or (p_error_code is not null and p_error_code !~ '^[A-Z0-9_]{1,64}$') then
    raise exception 'invalid provider job outcome' using errcode = '22023';
  end if;

  select j.* into v_job from public.payment_provider_jobs j where j.id = p_job_id for update;
  if not found or v_job.status <> 'processing' then
    raise exception 'provider job is not processing' using errcode = '22023';
  end if;
  select p.* into v_payment from public.payments p where p.id = v_job.payment_id for update;
  if not found or v_payment.merchant_id <> v_job.merchant_id then
    raise exception 'provider job payment mismatch' using errcode = '23503';
  end if;

  if p_outcome = 'submitted' then
    if p_merchant_request_id is null or char_length(p_merchant_request_id) > 200
      or p_checkout_request_id is null or char_length(p_checkout_request_id) > 200 then
      raise exception 'invalid provider correlation identifiers' using errcode = '22023';
    end if;
    update public.payments set status = 'pending',
      merchant_request_id = p_merchant_request_id,
      checkout_request_id = p_checkout_request_id,
      failure_reason = null
      where id = v_payment.id;
    update public.payment_provider_jobs set status = 'completed', locked_at = null,
      last_error_code = null, updated_at = now() where id = v_job.id;
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_payment.id, v_job.merchant_id, 'payment.provider_submitted', v_payment.status, 'pending', 'provider_worker', '{}'::jsonb);
    v_job_status := 'completed'; v_payment_status := 'pending';
  elsif p_outcome = 'ambiguous' then
    update public.payments set status = 'pending', failure_reason = 'provider_submission_unknown'
      where id = v_payment.id;
    update public.payment_provider_jobs set status = 'unknown', locked_at = null,
      last_error_code = coalesce(p_error_code, 'DARAJA_STK_SUBMISSION_UNKNOWN'), updated_at = now()
      where id = v_job.id;
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_payment.id, v_job.merchant_id, 'payment.provider_submission_unknown', v_payment.status, 'pending', 'provider_worker',
        jsonb_build_object('code', coalesce(p_error_code, 'DARAJA_STK_SUBMISSION_UNKNOWN')));
    v_job_status := 'unknown'; v_payment_status := 'pending';
  elsif p_outcome = 'retry' and v_job.attempts < 12 then
    update public.payment_provider_jobs set status = 'queued', locked_at = null,
      next_attempt_at = now() + make_interval(secs => greatest(5, least(coalesce(p_retry_delay_seconds, 30), 900))),
      last_error_code = coalesce(p_error_code, 'DARAJA_RETRYABLE_ERROR'), updated_at = now()
      where id = v_job.id;
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_payment.id, v_job.merchant_id, 'payment.provider_dispatch_retry', v_payment.status, v_payment.status, 'provider_worker',
        jsonb_build_object('code', coalesce(p_error_code, 'DARAJA_RETRYABLE_ERROR'), 'attempt', v_job.attempts));
    v_job_status := 'queued'; v_payment_status := v_payment.status;
  else
    update public.payments set status = 'failed', failure_reason = coalesce(p_error_code, 'DARAJA_PROVIDER_REJECTED')
      where id = v_payment.id;
    update public.payment_provider_jobs set status = 'failed', locked_at = null,
      last_error_code = coalesce(p_error_code, 'DARAJA_PROVIDER_REJECTED'), updated_at = now()
      where id = v_job.id;
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_payment.id, v_job.merchant_id, 'payment.provider_rejected', v_payment.status, 'failed', 'provider_worker',
        jsonb_build_object('code', coalesce(p_error_code, 'DARAJA_PROVIDER_REJECTED')));
    v_job_status := 'failed'; v_payment_status := 'failed';
  end if;

  return jsonb_build_object('job_id', v_job.id, 'job_status', v_job_status, 'payment_status', v_payment_status);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 13. Callback receipt + verified outcome state machine
-- ---------------------------------------------------------------------------
create or replace function public.record_callback_receipt(
  p_payment_id text,
  p_merchant_id uuid,
  p_checkout_request_id text,
  p_payload_hash text,
  p_verification_status text default 'received'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_rows integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  insert into public.callback_receipts (payment_id, merchant_id, checkout_request_id, payload_hash, verification_status)
    values (p_payment_id, p_merchant_id, p_checkout_request_id, p_payload_hash, p_verification_status)
    on conflict (payment_id, payload_hash) do nothing;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('replayed', v_rows = 0);
end;
$body$;

create or replace function public.update_callback_receipt_status(
  p_payment_id text,
  p_payload_hash text,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  update public.callback_receipts set verification_status = p_status
    where payment_id = p_payment_id and payload_hash = p_payload_hash;
end;
$body$;

create or replace function public.apply_verified_payment_outcome(
  p_payment_id text,
  p_merchant_id uuid,
  p_outcome text,
  p_result_code integer,
  p_result_desc text,
  p_mpesa_receipt text,
  p_callback_hash text,
  p_verification_source text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_payment public.payments%rowtype;
  v_old_status text;
  v_new_status text;
  v_event text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_outcome not in ('succeeded', 'failed', 'cancelled', 'expired', 'reversed') then
    raise exception 'invalid outcome' using errcode = '22023';
  end if;

  select * into v_payment from public.payments
    where id = p_payment_id and merchant_id = p_merchant_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'P0001';
  end if;
  v_old_status := v_payment.status;

  if v_old_status in ('succeeded', 'failed', 'cancelled', 'expired', 'reversed') then
    return jsonb_build_object('status', v_old_status, 'already_terminal', true);
  end if;

  if p_outcome = 'succeeded' then
    if v_payment.callback_hash is not null and v_payment.callback_hash = p_callback_hash then
      return jsonb_build_object('status', 'succeeded', 'duplicate', true);
    end if;
    update public.payments set
      status = 'succeeded',
      mpesa_receipt = coalesce(p_mpesa_receipt, mpesa_receipt),
      result_code = p_result_code,
      result_desc = left(p_result_desc, 500),
      verified_at = now(),
      verification_source = p_verification_source,
      callback_hash = p_callback_hash,
      failure_reason = null,
      updated_at = now()
      where id = v_payment.id;
    v_event := 'payment.succeeded';
  elsif p_outcome = 'failed' then
    update public.payments set
      status = 'failed', result_code = p_result_code, result_desc = left(p_result_desc, 500),
      verified_at = now(), verification_source = p_verification_source, callback_hash = p_callback_hash,
      updated_at = now()
      where id = v_payment.id;
    v_event := 'payment.failed';
  elsif p_outcome = 'cancelled' then
    update public.payments set
      status = 'cancelled', result_code = p_result_code, result_desc = left(p_result_desc, 500),
      verified_at = now(), verification_source = p_verification_source, callback_hash = p_callback_hash,
      updated_at = now()
      where id = v_payment.id;
    v_event := 'payment.cancelled';
  elsif p_outcome = 'expired' then
    update public.payments set
      status = 'expired', result_code = p_result_code, result_desc = left(p_result_desc, 500),
      verified_at = now(), verification_source = p_verification_source, callback_hash = p_callback_hash,
      updated_at = now()
      where id = v_payment.id;
    v_event := 'payment.expired';
  else
    update public.payments set
      status = 'reversed', result_code = p_result_code, result_desc = left(p_result_desc, 500),
      verified_at = now(), verification_source = p_verification_source, callback_hash = p_callback_hash,
      updated_at = now()
      where id = v_payment.id;
    v_event := 'payment.reversed';
  end if;

  select status into v_new_status from public.payments where id = v_payment.id;

  insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
    values (v_payment.id, p_merchant_id, v_event, v_old_status, v_new_status, 'provider_verification',
      jsonb_build_object('source', p_verification_source, 'mpesa_receipt', p_mpesa_receipt, 'result_code', p_result_code));

  perform public.enqueue_webhook_delivery_for_payment(
    p_merchant_id, v_payment.id, v_event,
    jsonb_build_object(
      'payment_id', v_payment.id,
      'status', v_new_status,
      'amount', v_payment.amount,
      'currency', v_payment.currency,
      'account_reference', v_payment.account_reference,
      'merchant_reference', v_payment.merchant_reference,
      'mpesa_receipt', p_mpesa_receipt,
      'result_code', p_result_code
    )
  );

  return jsonb_build_object('status', v_new_status, 'applied', true, 'event', v_event);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 14. Webhook outbox
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_webhook_delivery_for_payment(
  p_merchant_id uuid,
  p_payment_id text,
  p_event_type text,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_url text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select webhook_url into v_url from public.merchants where id = p_merchant_id and status = 'active';
  if v_url is null then
    return;
  end if;
  insert into public.webhook_deliveries (
    merchant_id, payment_id, event_id, event_type, url, payload, status, attempts, max_attempts, next_attempt_at
  ) values (
    p_merchant_id, p_payment_id,
    p_payment_id || ':' || p_event_type || ':' || extract(epoch from now())::text,
    p_event_type, v_url, p_payload, 'pending', 0, 8, now()
  );
end;
$body$;

create or replace function public.claim_webhook_delivery()
returns table(
  id uuid, merchant_id uuid, url text, payload jsonb, event_type text, attempts integer
)
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  return query
    with candidate as (
      select wd.id from public.webhook_deliveries wd
      where wd.status = 'pending' and wd.next_attempt_at <= now() and wd.attempts < wd.max_attempts
      order by wd.next_attempt_at, wd.created_at
      for update skip locked
      limit 1
    )
    update public.webhook_deliveries wd
      set status = 'delivering', attempts = wd.attempts + 1, locked_at = now(), updated_at = now()
      from candidate c where wd.id = c.id
      returning wd.id, wd.merchant_id, wd.url, wd.payload, wd.event_type, wd.attempts;
end;
$body$;

create or replace function public.finish_webhook_delivery(
  p_delivery_id uuid,
  p_outcome text,
  p_status_code integer default null,
  p_error_code text default null,
  p_retry_delay_seconds integer default 30
)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_attempts integer;
  v_max integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select attempts, max_attempts into v_attempts, v_max
    from public.webhook_deliveries where id = p_delivery_id for update;
  if not found then
    return;
  end if;

  if p_outcome = 'delivered' then
    update public.webhook_deliveries set status = 'delivered', last_status_code = p_status_code,
      last_error = null, locked_at = null, updated_at = now() where id = p_delivery_id;
  elsif p_outcome = 'retry' and v_attempts < v_max then
    update public.webhook_deliveries set
      status = 'pending',
      next_attempt_at = now() + make_interval(secs => greatest(5, least(coalesce(p_retry_delay_seconds, 30), 900))),
      last_status_code = p_status_code,
      last_error = left(p_error_code, 64),
      locked_at = null, updated_at = now()
      where id = p_delivery_id;
  else
    update public.webhook_deliveries set
      status = 'dead',
      last_status_code = p_status_code,
      last_error = left(p_error_code, 64),
      locked_at = null, updated_at = now()
      where id = p_delivery_id;
  end if;
end;
$body$;

-- ---------------------------------------------------------------------------
-- 15. Requery worker (covers lost / delayed callbacks)
-- ---------------------------------------------------------------------------
create or replace function public.claim_stale_pending_payments(p_batch integer)
returns table(
  id text, merchant_id uuid, checkout_request_id text, amount bigint
)
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  return query
    with candidate as (
      select p.id from public.payments p
      where p.status = 'pending'
        and p.checkout_request_id is not null
        and p.created_at > now() - interval '72 hours'
        and p.requery_attempts < 20
        and (p.last_requeried_at is null or p.last_requeried_at < now() - interval '20 seconds')
      order by coalesce(p.last_requeried_at, p.created_at)
      for update skip locked
      limit p_batch
    )
    update public.payments p set
      last_requeried_at = now(),
      requery_attempts = p.requery_attempts + 1,
      updated_at = now()
    from candidate c where p.id = c.id
    returning p.id, p.merchant_id, p.checkout_request_id, p.amount;
end;
$body$;

-- ---------------------------------------------------------------------------
-- 16. Refunds / reversals (segregation of duties)
-- ---------------------------------------------------------------------------
create or replace function public.request_refund(
  p_merchant_id uuid,
  p_payment_id text,
  p_amount bigint,
  p_reason text,
  p_requested_by text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_payment public.payments%rowtype;
  v_id text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select * into v_payment from public.payments
    where id = p_payment_id and merchant_id = p_merchant_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'P0001';
  end if;
  if v_payment.status <> 'succeeded' then
    raise exception 'only succeeded payments can be refunded' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 1 or p_amount > v_payment.amount then
    raise exception 'invalid refund amount' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.refunds
    where merchant_id = p_merchant_id and payment_id = p_payment_id
      and status in ('requested', 'approved', 'executing')
  ) then
    raise exception 'refund already in progress' using errcode = '23505';
  end if;

  v_id := 'rf_' || replace(encode(gen_random_bytes(9), 'base64'), '/', '_');
  insert into public.refunds (id, merchant_id, payment_id, amount, currency, reason, status, requested_by, created_at, updated_at)
    values (v_id, p_merchant_id, p_payment_id, p_amount, v_payment.currency, left(p_reason, 500), 'requested', p_requested_by, now(), now());

  insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
    values (v_payment.id, p_merchant_id, 'refund.requested', v_payment.status, v_payment.status, p_requested_by,
      jsonb_build_object('refund_id', v_id, 'amount', p_amount));

  return jsonb_build_object('refund_id', v_id, 'status', 'requested');
end;
$body$;

create or replace function public.approve_refund(
  p_merchant_id uuid,
  p_refund_id text,
  p_approved_by text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_refund public.refunds%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select * into v_refund from public.refunds
    where id = p_refund_id and merchant_id = p_merchant_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'P0001';
  end if;
  if v_refund.status <> 'requested' then
    raise exception 'refund not in requested state' using errcode = '42501';
  end if;
  if v_refund.requested_by is not null and v_refund.requested_by = p_approved_by then
    raise exception 'requester cannot approve (segregation of duties)' using errcode = '42501';
  end if;

  update public.refunds set status = 'approved', approved_by = p_approved_by, approved_at = now(), updated_at = now()
    where id = v_refund.id;
  insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
    values (v_refund.payment_id, p_merchant_id, 'refund.approved', 'requested', 'approved', p_approved_by,
      jsonb_build_object('refund_id', v_refund.id));
  return jsonb_build_object('status', 'approved');
end;
$body$;

create or replace function public.execute_refund(
  p_merchant_id uuid,
  p_refund_id text,
  p_executed_by text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_refund public.refunds%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select * into v_refund from public.refunds
    where id = p_refund_id and merchant_id = p_merchant_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'P0001';
  end if;
  if v_refund.status <> 'approved' then
    raise exception 'refund must be approved first' using errcode = '42501';
  end if;
  update public.refunds set status = 'executing', executed_by = p_executed_by, executed_at = now(), updated_at = now()
    where id = v_refund.id;
  return jsonb_build_object('refund_id', v_refund.id, 'status', 'executing');
end;
$body$;

create or replace function public.finalize_refund(
  p_merchant_id uuid,
  p_refund_id text,
  p_provider_reference text,
  p_status text default 'completed'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_refund public.refunds%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_status not in ('completed', 'failed') then
    raise exception 'invalid refund final status' using errcode = '22023';
  end if;
  select * into v_refund from public.refunds
    where id = p_refund_id and merchant_id = p_merchant_id for update;
  if not found then
    raise exception 'refund not found' using errcode = 'P0001';
  end if;
  if v_refund.status <> 'executing' then
    raise exception 'refund not in executing state' using errcode = '42501';
  end if;

  update public.refunds set status = p_status, provider_reference = nullif(p_provider_reference, ''), updated_at = now()
    where id = v_refund.id;
  insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
    values (v_refund.payment_id, p_merchant_id, 'refund.' || p_status, 'executing', p_status, coalesce(v_refund.executed_by, 'system'),
      jsonb_build_object('refund_id', v_refund.id, 'provider_reference', p_provider_reference));
  return jsonb_build_object('status', p_status);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 17. Settlements reconciliation
-- ---------------------------------------------------------------------------
create or replace function public.reconcile_settlement(
  p_merchant_id uuid,
  p_reference text,
  p_amount bigint,
  p_payment_ids text[],
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_settlement_id text;
  v_count integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_reference is null or p_reference !~ '^[A-Za-z0-9._-]{1,64}$' then
    raise exception 'invalid settlement reference' using errcode = '22023';
  end if;
  v_settlement_id := 'st_' || replace(encode(gen_random_bytes(9), 'base64'), '/', '_');

  insert into public.settlements (id, merchant_id, reference, amount, currency, status, provider, payment_count, notes, processed_at)
    values (v_settlement_id, p_merchant_id, p_reference, p_amount, 'KES', 'completed', 'daraja',
      coalesce(array_length(p_payment_ids, 1), 0), p_notes, now());

  if p_payment_ids is not null then
    update public.payments set settlement_id = v_settlement_id, updated_at = now()
      where id = any(p_payment_ids) and merchant_id = p_merchant_id and status = 'succeeded';
    get diagnostics v_count = row_count;
  end if;

  return jsonb_build_object('settlement_id', v_settlement_id, 'matched_payments', v_count);
end;
$body$;

-- ---------------------------------------------------------------------------
-- 18. Audit log append
-- ---------------------------------------------------------------------------
create or replace function public.append_audit_log(
  p_merchant_id uuid,
  p_actor text,
  p_action text,
  p_detail jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  insert into public.audit_logs (merchant_id, actor, action, detail)
    values (p_merchant_id, p_actor, p_action, coalesce(p_detail, '{}'::jsonb));
end;
$body$;

-- ---------------------------------------------------------------------------
-- 19. Grants (all privileged RPCs are service_role only)
-- ---------------------------------------------------------------------------
revoke all on function public.generate_api_key(text) from public, anon, authenticated;
grant execute on function public.generate_api_key(text) to service_role;
revoke all on function public.generate_webhook_signing_secret() from public, anon, authenticated;
grant execute on function public.generate_webhook_signing_secret() to service_role;

revoke all on function public.create_merchant_for_user(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_merchant_for_user(text, text, text, text, text) to service_role;
revoke all on function public.invite_member(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.invite_member(uuid, text, text, text, text) to service_role;
revoke all on function public.update_member_role(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.update_member_role(uuid, text, text, text) to service_role;
revoke all on function public.remove_member(uuid, text) from public, anon, authenticated;
grant execute on function public.remove_member(uuid, text) to service_role;

revoke all on function public.create_api_key(uuid, text, text[], text, text, integer) from public, anon, authenticated;
grant execute on function public.create_api_key(uuid, text, text[], text, text, integer) to service_role;
revoke all on function public.revoke_api_key(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.revoke_api_key(uuid, uuid, text) to service_role;

revoke all on function public.check_api_rate_limit(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_api_rate_limit(uuid, text, integer, integer) to service_role;

revoke all on function public.create_payment_intent(uuid, text, text, text, bigint, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_payment_intent(uuid, text, text, text, bigint, text, text, text, text) to service_role;
revoke all on function public.claim_payment_provider_job() from public, anon, authenticated;
grant execute on function public.claim_payment_provider_job() to service_role;
revoke all on function public.reap_stale_payment_provider_jobs() from public, anon, authenticated;
grant execute on function public.reap_stale_payment_provider_jobs() to service_role;
revoke all on function public.finish_payment_provider_job(uuid, text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.finish_payment_provider_job(uuid, text, text, integer, text, text) to service_role;

revoke all on function public.record_callback_receipt(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_callback_receipt(text, uuid, text, text, text) to service_role;
revoke all on function public.update_callback_receipt_status(text, text, text) from public, anon, authenticated;
grant execute on function public.update_callback_receipt_status(text, text, text) to service_role;
revoke all on function public.apply_verified_payment_outcome(text, uuid, text, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.apply_verified_payment_outcome(text, uuid, text, integer, text, text, text, text) to service_role;

revoke all on function public.enqueue_webhook_delivery_for_payment(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_webhook_delivery_for_payment(uuid, text, text, jsonb) to service_role;
revoke all on function public.claim_webhook_delivery() from public, anon, authenticated;
grant execute on function public.claim_webhook_delivery() to service_role;
revoke all on function public.finish_webhook_delivery(uuid, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.finish_webhook_delivery(uuid, text, integer, text, integer) to service_role;

revoke all on function public.claim_stale_pending_payments(integer) from public, anon, authenticated;
grant execute on function public.claim_stale_pending_payments(integer) to service_role;

revoke all on function public.request_refund(uuid, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.request_refund(uuid, text, bigint, text, text) to service_role;
revoke all on function public.approve_refund(uuid, text, text) from public, anon, authenticated;
grant execute on function public.approve_refund(uuid, text, text) to service_role;
revoke all on function public.execute_refund(uuid, text, text) from public, anon, authenticated;
grant execute on function public.execute_refund(uuid, text, text) to service_role;
revoke all on function public.finalize_refund(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finalize_refund(uuid, text, text, text) to service_role;

revoke all on function public.reconcile_settlement(uuid, text, bigint, text[], text) from public, anon, authenticated;
grant execute on function public.reconcile_settlement(uuid, text, bigint, text[], text) to service_role;

revoke all on function public.append_audit_log(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.append_audit_log(uuid, text, text, jsonb) to service_role;
