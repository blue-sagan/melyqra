-- Local draft. Validate against a Supabase staging branch before applying.
-- The queue is private to trusted backend functions; merchant roles receive no access.
create table if not exists public.payment_provider_jobs (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null references public.payments(id) on delete restrict,
  merchant_id uuid not null references public.merchants(id) on delete restrict,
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
as $function$
declare
  v_payment public.payments%rowtype;
  v_inserted integer;
  v_job_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode = '42501', message = 'service role required';
  end if;
  if p_merchant_id is null
    or p_destination_id is null
    or p_idempotency_key is null
    or p_idempotency_key !~ '^[A-Za-z0-9._:-]{8,128}$'
    or p_request_hash is null
    or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_amount is null or p_amount < 1 or p_amount > 250000
    or p_phone is null
    or p_phone !~ '^254[71][0-9]{8}$'
    or p_account_reference is null
    or p_account_reference !~ '^[A-Za-z0-9._-]{1,12}$'
    or (p_merchant_reference is not null and p_merchant_reference !~ '^[A-Za-z0-9._-]{1,64}$')
    or (p_description is not null and char_length(p_description) > 120) then
    raise exception using errcode = '22023', message = 'invalid payment intent';
  end if;
  if not exists (
    select 1 from public.merchants m
    where m.id = p_merchant_id and m.status = 'active'
  ) then
    raise exception using errcode = '42501', message = 'merchant unavailable';
  end if;
  if not exists (
    select 1 from public.destinations d
    where d.id = p_destination_id
      and d.merchant_id = p_merchant_id
      and d.status = 'active'
  ) then
    raise exception using errcode = '22023', message = 'destination unavailable';
  end if;

  insert into public.payments (
    id, merchant_id, destination_id, merchant_reference, amount, currency,
    phone, account_reference, description, status, idempotency_key,
    request_body_hash, callback_data
  ) values (
    gen_random_uuid()::text, p_merchant_id, p_destination_id,
    p_merchant_reference, p_amount, 'KES', p_phone, p_account_reference,
    p_description, 'created', p_idempotency_key, p_request_hash, '{}'::jsonb
  ) on conflict (merchant_id, idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  select p.* into v_payment
  from public.payments p
  where p.merchant_id = p_merchant_id and p.idempotency_key = p_idempotency_key;
  if not found then
    raise exception using errcode = 'P0001', message = 'payment intent could not be created';
  end if;
  if v_payment.request_body_hash <> p_request_hash then
    raise exception using errcode = '23505', message = 'idempotency key reused with different request';
  end if;

  if v_inserted = 1 then
    insert into public.payment_events (
      payment_id, merchant_id, event_type, from_status, to_status, actor, data
    ) values (
      v_payment.id, p_merchant_id, 'payment.intent_created', null, 'created',
      'merchant_api', jsonb_build_object('provider', 'daraja')
    );
    insert into public.payment_provider_jobs (
      payment_id, merchant_id, provider, job_type
    ) values (
      v_payment.id, p_merchant_id, 'daraja', 'stk_push'
    ) returning id into v_job_id;
  else
    select j.id into v_job_id
    from public.payment_provider_jobs j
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
$function$;

revoke all on function public.create_payment_intent(uuid, text, text, text, bigint, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_payment_intent(uuid, text, text, text, bigint, text, text, text, text)
  to service_role;

create or replace function public.claim_payment_provider_job()
returns table(job_id uuid, payment_id text, merchant_id uuid, attempts integer)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode = '42501', message = 'service role required';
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
$function$;

create or replace function public.reap_stale_payment_provider_jobs()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_job record;
  v_target_status text;
  v_count integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode = '42501', message = 'service role required';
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
    v_target_status := case when v_job.payment_status in ('created', 'pending') then 'pending' else v_job.payment_status end;
    update public.payments set status = 'pending', failure_reason = 'provider_submission_unknown'
      where id = v_job.payment_id and merchant_id = v_job.merchant_id and status in ('created', 'pending');
    insert into public.payment_events (payment_id, merchant_id, event_type, from_status, to_status, actor, data)
      values (v_job.payment_id, v_job.merchant_id, 'payment.provider_submission_unknown', v_job.payment_status, v_target_status, 'provider_worker',
        jsonb_build_object('code', 'DARAJA_WORKER_LEASE_EXPIRED'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;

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
as $function$
declare
  v_job public.payment_provider_jobs%rowtype;
  v_payment public.payments%rowtype;
  v_job_status text;
  v_payment_status text;
begin
  if auth.role() <> 'service_role' then
    raise exception using errcode = '42501', message = 'service role required';
  end if;
  if p_job_id is null or p_outcome is null
    or p_outcome not in ('submitted', 'rejected', 'ambiguous', 'retry')
    or (p_error_code is not null and p_error_code !~ '^[A-Z0-9_]{1,64}$') then
    raise exception using errcode = '22023', message = 'invalid provider job outcome';
  end if;

  select j.* into v_job from public.payment_provider_jobs j where j.id = p_job_id for update;
  if not found or v_job.status <> 'processing' then
    raise exception using errcode = '22023', message = 'provider job is not processing';
  end if;
  select p.* into v_payment from public.payments p where p.id = v_job.payment_id for update;
  if not found or v_payment.merchant_id <> v_job.merchant_id then
    raise exception using errcode = '23503', message = 'provider job payment mismatch';
  end if;

  if p_outcome = 'submitted' then
    if p_merchant_request_id is null or char_length(p_merchant_request_id) > 200
      or p_checkout_request_id is null or char_length(p_checkout_request_id) > 200 then
      raise exception using errcode = '22023', message = 'invalid provider correlation identifiers';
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
$function$;

revoke all on function public.claim_payment_provider_job() from public, anon, authenticated;
grant execute on function public.claim_payment_provider_job() to service_role;
revoke all on function public.reap_stale_payment_provider_jobs() from public, anon, authenticated;
grant execute on function public.reap_stale_payment_provider_jobs() to service_role;
revoke all on function public.finish_payment_provider_job(uuid, text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.finish_payment_provider_job(uuid, text, text, integer, text, text) to service_role;
