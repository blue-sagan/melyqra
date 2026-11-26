create or replace function public.current_merchant_id()
returns uuid
language sql
stable
set search_path = ''
as $function$
  select case
    when auth.jwt() ->> 'merchant_id'
      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (auth.jwt() ->> 'merchant_id')::uuid
    else null
  end;
$function$;

create or replace function public.payment_events_immutable()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'payment_events is append-only (UPDATE forbidden)';
end;
$function$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

alter policy admin_users_self on public.admin_users to authenticated;
alter policy merchant_select_api_keys on public.api_keys to authenticated;
alter policy merchant_select_collections on public.collections to authenticated;
alter policy merchant_select_destinations on public.destinations to authenticated;
alter policy merchant_select_merchants on public.merchants to authenticated;
alter policy merchant_select_payment_events on public.payment_events to authenticated;
alter policy merchant_select_payments on public.payments to authenticated;
alter policy merchant_select_settlements on public.settlements to authenticated;
alter policy merchant_select_webhook_deliveries on public.webhook_deliveries to authenticated;

revoke execute on function public.current_merchant_id() from public, anon;
grant execute on function public.current_merchant_id() to authenticated, service_role;
