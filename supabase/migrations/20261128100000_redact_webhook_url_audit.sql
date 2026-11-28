-- Keep webhook endpoint query tokens out of durable audit metadata.
-- The endpoint itself remains stored on merchants.webhook_url for delivery;
-- only the audit event is reduced to the hostname.

create or replace function public.update_webhook_config_audited(
  p_merchant_id uuid, p_webhook_url text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_host text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_webhook_url is null or p_webhook_url !~* '^https://[^/]+(/|$)' then
    raise exception 'valid HTTPS webhook URL required' using errcode = '22023';
  end if;

  v_host := split_part(split_part(p_webhook_url, '://', 2), '/', 1);
  update public.merchants
     set webhook_url = p_webhook_url, updated_at = now()
   where id = p_merchant_id;
  if not found then
    raise exception 'merchant not found' using errcode = 'P0001';
  end if;

  perform public.append_audit_log(
    p_merchant_id,
    p_actor_user_id::text,
    'webhook.configured',
    jsonb_build_object('host', v_host)
  );
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.update_webhook_config_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.update_webhook_config_audited(uuid,text,uuid) to service_role;
