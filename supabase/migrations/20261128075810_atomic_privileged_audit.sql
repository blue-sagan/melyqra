-- Make every dashboard mutation audit-atomic.
--
-- Each wrapper calls the existing tenant-scoped/service_role RPC or performs
-- the existing direct table mutation, then appends its audit event in the same
-- PostgreSQL transaction. A failed audit insert rolls back the mutation.

create or replace function public.create_merchant_for_user_audited(
  p_user_id uuid, p_name text, p_signing_secret_encrypted text, p_webhook_url text default null
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb; v_merchant_id uuid;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.create_merchant_for_user(p_user_id, p_name, p_signing_secret_encrypted, p_webhook_url);
  v_merchant_id := (v_result->>'merchant_id')::uuid;
  perform public.append_audit_log(v_merchant_id, p_user_id::text, 'merchant.created', jsonb_build_object('name', p_name));
  return v_result;
end;
$function$;

create or replace function public.create_destination_audited(
  p_merchant_id uuid, p_destination_id text, p_type text, p_shortcode text,
  p_account_reference text, p_passkey_encrypted text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  insert into public.destinations(id, merchant_id, type, shortcode, account_reference, passkey_encrypted, status)
  values(p_destination_id, p_merchant_id, p_type, p_shortcode, p_account_reference, p_passkey_encrypted, 'active');
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'destination.created',
    jsonb_build_object('destination_id', p_destination_id, 'type', p_type));
  return jsonb_build_object('id', p_destination_id);
end;
$function$;

create or replace function public.update_webhook_config_audited(
  p_merchant_id uuid, p_webhook_url text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  update public.merchants set webhook_url = p_webhook_url, updated_at = now() where id = p_merchant_id;
  if not found then raise exception 'merchant not found' using errcode = 'P0001'; end if;
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'webhook.configured',
    jsonb_build_object('url', p_webhook_url));
  return jsonb_build_object('ok', true);
end;
$function$;

create or replace function public.rotate_webhook_secret_audited(
  p_merchant_id uuid, p_signing_secret_encrypted text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  if p_signing_secret_encrypted is null or p_signing_secret_encrypted !~ '^v1\.' then
    raise exception 'encrypted signing secret required' using errcode = '22023';
  end if;
  update public.merchants set signing_secret_encrypted = p_signing_secret_encrypted, updated_at = now() where id = p_merchant_id;
  if not found then raise exception 'merchant not found' using errcode = 'P0001'; end if;
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'webhook.secret_rotated', '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$function$;

create or replace function public.create_api_key_audited(
  p_merchant_id uuid, p_name text, p_scopes text[], p_environment text,
  p_created_by text, p_rate_limit_per_minute integer, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.create_api_key(p_merchant_id, p_name, p_scopes, p_environment, p_created_by, p_rate_limit_per_minute);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'api_key.created',
    jsonb_build_object('key_id', v_result->>'id', 'environment', p_environment, 'scopes', p_scopes));
  return v_result;
end;
$function$;

create or replace function public.revoke_api_key_audited(
  p_merchant_id uuid, p_key_id uuid, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.revoke_api_key(p_merchant_id, p_key_id, p_actor_user_id::text);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'api_key.revoked', jsonb_build_object('key_id', p_key_id));
  return v_result;
end;
$function$;

create or replace function public.request_refund_audited(
  p_merchant_id uuid, p_payment_id text, p_amount bigint, p_reason text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.request_refund(p_merchant_id, p_payment_id, p_amount, p_reason, p_actor_user_id::text);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'refund.requested',
    jsonb_build_object('payment_id', p_payment_id, 'amount', p_amount));
  return v_result;
end;
$function$;

create or replace function public.approve_refund_audited(
  p_merchant_id uuid, p_refund_id text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.approve_refund(p_merchant_id, p_refund_id, p_actor_user_id::text);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'refund.approved', jsonb_build_object('refund_id', p_refund_id));
  return v_result;
end;
$function$;

create or replace function public.execute_refund_audited(
  p_merchant_id uuid, p_refund_id text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.execute_refund(p_merchant_id, p_refund_id, p_actor_user_id::text);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'refund.execution_started', jsonb_build_object('refund_id', p_refund_id));
  return v_result;
end;
$function$;

create or replace function public.finalize_refund_audited(
  p_merchant_id uuid, p_refund_id text, p_provider_reference text, p_status text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.finalize_refund(p_merchant_id, p_refund_id, p_provider_reference, p_status);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'refund.executed',
    jsonb_build_object('refund_id', p_refund_id, 'status', p_status));
  return v_result;
end;
$function$;

create or replace function public.reconcile_settlement_audited(
  p_merchant_id uuid, p_reference text, p_amount bigint, p_payment_ids text[],
  p_notes text, p_actor_user_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb;
begin
  if auth.role() <> 'service_role' then raise exception 'service role required' using errcode = '42501'; end if;
  v_result := public.reconcile_settlement(p_merchant_id, p_reference, p_amount, p_payment_ids, p_notes);
  perform public.append_audit_log(p_merchant_id, p_actor_user_id::text, 'settlement.reconciled',
    jsonb_build_object('reference', p_reference, 'amount', p_amount, 'payment_ids', p_payment_ids));
  return v_result;
end;
$function$;

revoke all on function public.create_merchant_for_user_audited(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.create_merchant_for_user_audited(uuid,text,text,text) to service_role;
revoke all on function public.create_destination_audited(uuid,text,text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.create_destination_audited(uuid,text,text,text,text,text,uuid) to service_role;
revoke all on function public.update_webhook_config_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.update_webhook_config_audited(uuid,text,uuid) to service_role;
revoke all on function public.rotate_webhook_secret_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.rotate_webhook_secret_audited(uuid,text,uuid) to service_role;
revoke all on function public.create_api_key_audited(uuid,text,text[],text,text,integer,uuid) from public, anon, authenticated;
grant execute on function public.create_api_key_audited(uuid,text,text[],text,text,integer,uuid) to service_role;
revoke all on function public.revoke_api_key_audited(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.revoke_api_key_audited(uuid,uuid,uuid) to service_role;
revoke all on function public.request_refund_audited(uuid,text,bigint,text,uuid) from public, anon, authenticated;
grant execute on function public.request_refund_audited(uuid,text,bigint,text,uuid) to service_role;
revoke all on function public.approve_refund_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.approve_refund_audited(uuid,text,uuid) to service_role;
revoke all on function public.execute_refund_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.execute_refund_audited(uuid,text,uuid) to service_role;
revoke all on function public.finalize_refund_audited(uuid,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.finalize_refund_audited(uuid,text,text,text,uuid) to service_role;
revoke all on function public.reconcile_settlement_audited(uuid,text,bigint,text[],text,uuid) from public, anon, authenticated;
grant execute on function public.reconcile_settlement_audited(uuid,text,bigint,text[],text,uuid) to service_role;
