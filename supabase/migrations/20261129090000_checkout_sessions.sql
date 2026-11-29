-- Hosted / embeddable checkout sessions.
--
-- Flow: a merchant server (API key) creates a checkout session for a fixed
-- amount and references. The shopper opens the Melyqra-hosted checkout page
-- (inline iframe, modal iframe, or full-page redirect), enters their M-Pesa
-- number, and the page starts the payment through `start_checkout_payment`,
-- which reuses `create_payment_intent` (same validation, idempotency, job
-- queue and webhooks as the direct API). The session follows its latest
-- payment through a trigger on `payments`.
--
-- Trust model:
--   * Only the service role (Edge Functions) can create, read or start a
--     session; `anon`/`authenticated` get no table or function access except
--     merchant members reading their own sessions through RLS.
--   * The session id is a 256-bit capability (cs_<env>_<43 base64url chars>)
--     that the merchant hands to its own shopper. Knowing it lets someone see
--     the amount/description and send an STK prompt to a phone they type in;
--     the payment itself is still authorised only by the M-Pesa PIN on that
--     phone. Attempts are capped per session and rate limited per session.
--   * Amount, destination and references are fixed at creation by the
--     merchant server; the public path can only supply a phone number.

create table if not exists public.checkout_sessions (
  id text primary key
    check (id ~ '^cs_(test|live)_[A-Za-z0-9_-]{32,64}$'),
  merchant_id uuid not null references public.merchants(id) on delete restrict,
  destination_id text not null references public.destinations(id) on delete restrict,
  api_key_id uuid references public.api_keys(id) on delete set null,
  created_by text not null default 'merchant_api'
    check (created_by = 'merchant_api'),
  environment text not null check (environment in ('test', 'live')),
  amount bigint not null check (amount between 1 and 250000),
  currency text not null default 'KES' check (currency = 'KES'),
  account_reference text not null check (account_reference ~ '^[A-Za-z0-9._-]{1,12}$'),
  merchant_reference text check (merchant_reference is null or merchant_reference ~ '^[A-Za-z0-9._-]{1,64}$'),
  description text check (description is null or char_length(description) between 1 and 120),
  embed_origin text check (
    embed_origin is null
    or embed_origin ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]{1,5})?$'
    or embed_origin ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'
  ),
  return_url text check (
    return_url is null
    or (char_length(return_url) <= 2048 and (return_url ~ '^https://' or return_url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(/|$)'))
  ),
  status text not null default 'open'
    check (status in ('open', 'processing', 'paid', 'failed', 'expired', 'cancelled')),
  payment_id text references public.payments(id) on delete set null,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9._:-]{8,128}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, idempotency_key),
  check (attempt_count <= max_attempts)
);

create index if not exists checkout_sessions_merchant_created_idx on public.checkout_sessions (merchant_id, created_at desc);
create index if not exists checkout_sessions_payment_idx on public.checkout_sessions (payment_id) where payment_id is not null;
create index if not exists checkout_sessions_destination_idx on public.checkout_sessions (destination_id);
create index if not exists checkout_sessions_api_key_idx on public.checkout_sessions (api_key_id) where api_key_id is not null;

alter table public.checkout_sessions enable row level security;

drop policy if exists merchant_select_checkout_sessions on public.checkout_sessions;
create policy merchant_select_checkout_sessions on public.checkout_sessions
  for select to authenticated
  using (merchant_id = (select public.current_merchant_id()));

revoke all on table public.checkout_sessions from public, anon, authenticated;
grant select on table public.checkout_sessions to authenticated;
revoke truncate, references, trigger on table public.checkout_sessions from service_role;
grant select, insert, update on table public.checkout_sessions to service_role;

-- ---------------------------------------------------------------------------
-- Create (merchant API key; called by the Edge Function only)
-- ---------------------------------------------------------------------------
create or replace function public.create_checkout_session(
  p_session_id text,
  p_merchant_id uuid,
  p_api_key_id uuid,
  p_created_by text,
  p_environment text,
  p_destination_id text,
  p_idempotency_key text,
  p_request_hash text,
  p_amount bigint,
  p_account_reference text,
  p_merchant_reference text,
  p_description text,
  p_embed_origin text,
  p_return_url text,
  p_expires_in_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_session public.checkout_sessions%rowtype;
  v_inserted integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_session_id is null or p_session_id !~ ('^cs_' || coalesce(p_environment, 'x') || '_[A-Za-z0-9_-]{32,64}$')
    or p_merchant_id is null or p_destination_id is null
    or p_created_by is null or p_created_by <> 'merchant_api'
    or p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9._:-]{8,128}$'
    or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_amount is null or p_amount < 1 or p_amount > 250000
    or p_account_reference is null or p_account_reference !~ '^[A-Za-z0-9._-]{1,12}$'
    or (p_merchant_reference is not null and p_merchant_reference !~ '^[A-Za-z0-9._-]{1,64}$')
    or (p_description is not null and (char_length(p_description) < 1 or char_length(p_description) > 120))
    or p_expires_in_minutes is null or p_expires_in_minutes < 5 or p_expires_in_minutes > 1440 then
    raise exception 'invalid checkout session' using errcode = '22023';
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

  insert into public.checkout_sessions (
    id, merchant_id, destination_id, api_key_id, created_by, environment, amount, currency,
    account_reference, merchant_reference, description, embed_origin, return_url,
    idempotency_key, request_hash, expires_at
  ) values (
    p_session_id, p_merchant_id, p_destination_id, p_api_key_id, p_created_by, p_environment, p_amount, 'KES',
    p_account_reference, p_merchant_reference, p_description, p_embed_origin, p_return_url,
    p_idempotency_key, p_request_hash, now() + make_interval(mins => p_expires_in_minutes)
  ) on conflict (merchant_id, idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  select cs.* into v_session from public.checkout_sessions cs
    where cs.merchant_id = p_merchant_id and cs.idempotency_key = p_idempotency_key;
  if not found then
    raise exception 'checkout session could not be created' using errcode = 'P0001';
  end if;
  if v_session.request_hash <> p_request_hash then
    raise exception 'idempotency key reused with different request' using errcode = '23505';
  end if;

  return jsonb_build_object(
    'id', v_session.id,
    'status', v_session.status,
    'environment', v_session.environment,
    'amount', v_session.amount,
    'currency', v_session.currency,
    'account_reference', v_session.account_reference,
    'merchant_reference', v_session.merchant_reference,
    'description', v_session.description,
    'embed_origin', v_session.embed_origin,
    'return_url', v_session.return_url,
    'expires_at', v_session.expires_at,
    'created_at', v_session.created_at,
    'replayed', v_inserted = 0
  );
end;
$body$;

-- ---------------------------------------------------------------------------
-- Lazy expiry: an open session past expires_at becomes expired on read/start.
-- A processing session keeps following its in-flight payment.
-- ---------------------------------------------------------------------------
create or replace function public.expire_checkout_session_if_due(p_session_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  update public.checkout_sessions
    set status = 'expired', updated_at = now()
    where id = p_session_id and status = 'open' and expires_at <= now();
end;
$body$;

-- ---------------------------------------------------------------------------
-- Public view (hosted checkout page). Only what the shopper needs.
-- ---------------------------------------------------------------------------
create or replace function public.get_checkout_session_public(p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_session public.checkout_sessions%rowtype;
  v_payment public.payments%rowtype;
  v_merchant_name text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_session_id is null or p_session_id !~ '^cs_(test|live)_[A-Za-z0-9_-]{32,64}$' then
    return null;
  end if;
  perform public.expire_checkout_session_if_due(p_session_id);
  select cs.* into v_session from public.checkout_sessions cs where cs.id = p_session_id;
  if not found then
    return null;
  end if;
  select m.name into v_merchant_name from public.merchants m where m.id = v_session.merchant_id;
  if v_session.payment_id is not null then
    select p.* into v_payment from public.payments p where p.id = v_session.payment_id;
  end if;

  return jsonb_build_object(
    'id', v_session.id,
    'merchant_id', v_session.merchant_id,
    'status', v_session.status,
    'environment', v_session.environment,
    'merchant_name', v_merchant_name,
    'amount', v_session.amount,
    'currency', v_session.currency,
    'account_reference', v_session.account_reference,
    'description', v_session.description,
    'embed_origin', v_session.embed_origin,
    'return_url', v_session.return_url,
    'expires_at', v_session.expires_at,
    'attempts_remaining', greatest(v_session.max_attempts - v_session.attempt_count, 0),
    'payment', case when v_payment.id is null then null else jsonb_build_object(
      'status', v_payment.status,
      'phone_hint', left(v_payment.phone, 6) || '•••' || right(v_payment.phone, 3),
      'mpesa_receipt', case when v_payment.status = 'succeeded' then v_payment.mpesa_receipt else null end,
      'result_code', v_payment.result_code
    ) end
  );
end;
$body$;

-- ---------------------------------------------------------------------------
-- Merchant view (API key GET /checkout-sessions/<id>, tenant-scoped).
-- ---------------------------------------------------------------------------
create or replace function public.get_checkout_session_for_merchant(p_merchant_id uuid, p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_session public.checkout_sessions%rowtype;
  v_payment public.payments%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_merchant_id is null or p_session_id is null or p_session_id !~ '^cs_(test|live)_[A-Za-z0-9_-]{32,64}$' then
    return null;
  end if;
  perform public.expire_checkout_session_if_due(p_session_id);
  select cs.* into v_session from public.checkout_sessions cs
    where cs.id = p_session_id and cs.merchant_id = p_merchant_id;
  if not found then
    return null;
  end if;
  if v_session.payment_id is not null then
    select p.* into v_payment from public.payments p where p.id = v_session.payment_id;
  end if;
  return jsonb_build_object(
    'id', v_session.id,
    'status', v_session.status,
    'environment', v_session.environment,
    'amount', v_session.amount,
    'currency', v_session.currency,
    'destination_id', v_session.destination_id,
    'account_reference', v_session.account_reference,
    'merchant_reference', v_session.merchant_reference,
    'description', v_session.description,
    'embed_origin', v_session.embed_origin,
    'return_url', v_session.return_url,
    'attempt_count', v_session.attempt_count,
    'max_attempts', v_session.max_attempts,
    'expires_at', v_session.expires_at,
    'completed_at', v_session.completed_at,
    'created_at', v_session.created_at,
    'payment', case when v_payment.id is null then null else jsonb_build_object(
      'id', v_payment.id,
      'status', v_payment.status,
      'mpesa_receipt', v_payment.mpesa_receipt,
      'result_code', v_payment.result_code,
      'updated_at', v_payment.updated_at
    ) end
  );
end;
$body$;

-- ---------------------------------------------------------------------------
-- Start (or report) the payment for a session. The public path supplies only
-- the shopper's phone; everything else comes from the session row.
-- Returns {outcome: started|in_progress|already_paid|expired|closed|attempts_exhausted|not_found}.
-- ---------------------------------------------------------------------------
create or replace function public.start_checkout_payment(p_session_id text, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_session public.checkout_sessions%rowtype;
  v_payment_status text;
  v_attempt integer;
  v_key text;
  v_hash text;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_session_id is null or p_session_id !~ '^cs_(test|live)_[A-Za-z0-9_-]{32,64}$'
    or p_phone is null or p_phone !~ '^254[71][0-9]{8}$' then
    raise exception 'invalid checkout payment' using errcode = '22023';
  end if;

  select cs.* into v_session from public.checkout_sessions cs where cs.id = p_session_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_session.status = 'paid' then
    return jsonb_build_object('outcome', 'already_paid', 'payment_id', v_session.payment_id);
  end if;
  if v_session.status = 'processing' then
    select p.status into v_payment_status from public.payments p where p.id = v_session.payment_id;
    if v_payment_status in ('created', 'pending') then
      return jsonb_build_object('outcome', 'in_progress', 'payment_id', v_session.payment_id);
    elsif v_payment_status in ('succeeded', 'reversed') then
      update public.checkout_sessions set status = 'paid', completed_at = coalesce(completed_at, now()), updated_at = now()
        where id = v_session.id;
      return jsonb_build_object('outcome', 'already_paid', 'payment_id', v_session.payment_id);
    end if;
    -- The previous attempt is terminal (failed/cancelled/expired): fall through.
  end if;
  if v_session.status in ('expired', 'cancelled', 'failed') then
    return jsonb_build_object('outcome', 'closed', 'status', v_session.status);
  end if;
  if v_session.expires_at <= now() then
    update public.checkout_sessions set status = 'expired', updated_at = now() where id = v_session.id;
    return jsonb_build_object('outcome', 'expired');
  end if;
  if v_session.attempt_count >= v_session.max_attempts then
    update public.checkout_sessions set status = 'failed', updated_at = now() where id = v_session.id;
    return jsonb_build_object('outcome', 'attempts_exhausted');
  end if;

  v_attempt := v_session.attempt_count + 1;
  v_key := 'checkout:' || v_session.id || ':' || v_attempt::text;
  v_hash := encode(sha256(convert_to(
    jsonb_build_object('checkout_session', v_session.id, 'attempt', v_attempt, 'phone', p_phone, 'amount', v_session.amount)::text,
    'UTF8')), 'hex');

  v_result := public.create_payment_intent(
    v_session.merchant_id, v_session.destination_id, v_key, v_hash, v_session.amount, p_phone,
    v_session.account_reference, v_session.merchant_reference, v_session.description
  );

  update public.checkout_sessions set
    payment_id = v_result->>'payment_id',
    attempt_count = v_attempt,
    status = 'processing',
    updated_at = now()
    where id = v_session.id;

  insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
    values (v_result->>'payment_id', v_session.merchant_id, 'payment.checkout_attempt', null, null, 'hosted_checkout',
      jsonb_build_object('checkout_session_id', v_session.id, 'attempt', v_attempt));

  return jsonb_build_object('outcome', 'started', 'payment_id', v_result->>'payment_id', 'attempt', v_attempt);
end;
$body$;

-- ---------------------------------------------------------------------------
-- Keep the session in step with its latest payment.
-- ---------------------------------------------------------------------------
create or replace function public.sync_checkout_session_from_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  if new.status in ('succeeded', 'reversed') then
    update public.checkout_sessions
      set status = 'paid', completed_at = coalesce(completed_at, now()), updated_at = now()
      where payment_id = new.id and status in ('processing', 'open', 'expired', 'failed');
  elsif new.status in ('failed', 'cancelled', 'expired') then
    update public.checkout_sessions
      set status = case
            when attempt_count >= max_attempts then 'failed'
            when expires_at <= now() then 'expired'
            else 'open' end,
          updated_at = now()
      where payment_id = new.id and status = 'processing';
  end if;
  return new;
end;
$body$;

drop trigger if exists payments_sync_checkout_session on public.payments;
create trigger payments_sync_checkout_session
  after update of status on public.payments
  for each row execute function public.sync_checkout_session_from_payment();

create or replace function public.touch_checkout_session()
returns trigger
language plpgsql
set search_path = ''
as $body$
begin
  new.updated_at := now();
  return new;
end;
$body$;

drop trigger if exists checkout_sessions_updated on public.checkout_sessions;
create trigger checkout_sessions_updated
  before update on public.checkout_sessions
  for each row execute function public.touch_checkout_session();

-- ---------------------------------------------------------------------------
-- Grants: Edge Functions (service role) only.
-- ---------------------------------------------------------------------------
revoke all on function public.create_checkout_session(text, uuid, uuid, text, text, text, text, text, bigint, text, text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.create_checkout_session(text, uuid, uuid, text, text, text, text, text, bigint, text, text, text, text, text, integer) to service_role;
revoke all on function public.expire_checkout_session_if_due(text) from public, anon, authenticated;
grant execute on function public.expire_checkout_session_if_due(text) to service_role;
revoke all on function public.get_checkout_session_public(text) from public, anon, authenticated;
grant execute on function public.get_checkout_session_public(text) to service_role;
revoke all on function public.get_checkout_session_for_merchant(uuid, text) from public, anon, authenticated;
grant execute on function public.get_checkout_session_for_merchant(uuid, text) to service_role;
revoke all on function public.start_checkout_payment(text, text) from public, anon, authenticated;
grant execute on function public.start_checkout_payment(text, text) to service_role;
revoke all on function public.sync_checkout_session_from_payment() from public, anon, authenticated;
revoke all on function public.touch_checkout_session() from public, anon, authenticated;
