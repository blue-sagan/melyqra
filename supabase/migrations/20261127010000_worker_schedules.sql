-- ---------------------------------------------------------------------------
-- Background worker scheduling (pg_cron + pg_net)
--
-- daraja-dispatch, daraja-requery and webhook-delivery are POST-only, secret-
-- authenticated workers. This migration adds:
--   * public.melyqra_invoke_worker(fn)  – POSTs to one worker with its secret
--   * public.melyqra_configure_worker_schedules(enabled) – (un)schedules them
--
-- NO SECRETS LIVE IN THIS FILE (the repository is public). The invoker reads
-- three Vault entries at call time and is a silent no-op until they exist:
--   melyqra_functions_base_url        e.g. https://<ref>.supabase.co/functions/v1
--   melyqra_dispatch_secret           == edge secret DARAJA_DISPATCH_SECRET
--   melyqra_webhook_delivery_secret   == edge secret WEBHOOK_DELIVERY_SECRET
-- Create them once with:  select vault.create_secret('<value>', '<name>');
--
-- Schedules are NOT enabled by this migration. Payment flags are off, and an
-- idle worker still costs an Edge invocation per tick. Turn them on together
-- with the flags:   select public.melyqra_configure_worker_schedules(true);
-- and off again:    select public.melyqra_configure_worker_schedules(false);
-- ---------------------------------------------------------------------------

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create or replace function public.melyqra_invoke_worker(p_function text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_base text;
  v_secret_name text;
  v_secret text;
begin
  v_secret_name := case p_function
    when 'daraja-dispatch' then 'melyqra_dispatch_secret'
    when 'daraja-requery' then 'melyqra_dispatch_secret'
    when 'webhook-delivery' then 'melyqra_webhook_delivery_secret'
  end;
  if v_secret_name is null then
    raise exception 'unknown worker %', p_function using errcode = '22023';
  end if;

  select decrypted_secret into v_base
    from vault.decrypted_secrets where name = 'melyqra_functions_base_url';
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = v_secret_name;

  -- Not configured yet: do nothing rather than fail every tick.
  if v_base is null or v_secret is null or length(v_secret) < 32 then
    return null;
  end if;
  if v_base !~ '^https://[A-Za-z0-9.-]+/functions/v1$' then
    raise exception 'melyqra_functions_base_url must be https://<host>/functions/v1' using errcode = '22023';
  end if;

  -- No Origin header: the workers reject browser-originated requests.
  return net.http_post(
    url := v_base || '/' || p_function,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-melyqra-worker-secret', v_secret
    ),
    timeout_milliseconds := 15000
  );
end;
$body$;

revoke all on function public.melyqra_invoke_worker(text) from public, anon, authenticated;

create or replace function public.melyqra_configure_worker_schedules(p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job record;
begin
  -- Idempotent: always drop our jobs first, then (re)create if enabled.
  for v_job in
    select jobid from cron.job
    where jobname in ('melyqra-daraja-dispatch', 'melyqra-daraja-requery', 'melyqra-webhook-delivery')
  loop
    perform cron.unschedule(v_job.jobid);
  end loop;

  if p_enabled then
    -- Dispatch claims one job per tick; 15 s keeps STK prompt latency low.
    perform cron.schedule('melyqra-daraja-dispatch', '15 seconds',
      $cron$select public.melyqra_invoke_worker('daraja-dispatch')$cron$);
    perform cron.schedule('melyqra-daraja-requery', '* * * * *',
      $cron$select public.melyqra_invoke_worker('daraja-requery')$cron$);
    perform cron.schedule('melyqra-webhook-delivery', '20 seconds',
      $cron$select public.melyqra_invoke_worker('webhook-delivery')$cron$);
  end if;

  return coalesce(
    (select jsonb_agg(jsonb_build_object('job', jobname, 'schedule', schedule) order by jobname)
       from cron.job where jobname like 'melyqra-%'),
    '[]'::jsonb
  );
end;
$body$;

revoke all on function public.melyqra_configure_worker_schedules(boolean) from public, anon, authenticated;
