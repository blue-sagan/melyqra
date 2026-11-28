-- Make the post-onboarding encryption-key rebind auditable and atomic.
-- The secret envelope is encrypted for the real merchant ID and must never be
-- copied into audit metadata.

create or replace function public.rebind_merchant_secret_audited(
  p_merchant_id uuid,
  p_signing_secret_encrypted text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_signing_secret_encrypted is null or p_signing_secret_encrypted !~ '^v1\.' then
    raise exception 'encrypted signing secret required' using errcode = '22023';
  end if;

  update public.merchants
     set signing_secret_encrypted = p_signing_secret_encrypted,
         updated_at = now()
   where id = p_merchant_id;
  if not found then
    raise exception 'merchant not found' using errcode = 'P0001';
  end if;

  perform public.append_audit_log(
    p_merchant_id,
    p_actor_user_id::text,
    'merchant.signing_secret_rebound',
    jsonb_build_object('key_version', split_part(p_signing_secret_encrypted, '.', 2))
  );
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.rebind_merchant_secret_audited(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.rebind_merchant_secret_audited(uuid,text,uuid) to service_role;
