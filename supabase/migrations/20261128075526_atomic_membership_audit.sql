-- Security remediation: atomic audit logging for merchant membership changes.
--
-- The API previously committed the membership mutation and then attempted a
-- best-effort audit write in a separate request. These wrappers make the
-- mutation and its audit record one PostgreSQL transaction: either both commit
-- or neither does. Existing RPCs and records are preserved.

create or replace function public.invite_member_audited(
  p_merchant_id uuid,
  p_email text,
  p_role text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  v_result := public.invite_member(p_merchant_id, p_email, p_role, p_actor_user_id);
  perform public.append_audit_log(
    p_merchant_id,
    p_actor_user_id::text,
    'member.invited',
    jsonb_build_object('member_id', v_result->>'id', 'role', p_role)
  );
  return v_result;
end;
$function$;

create or replace function public.update_member_role_audited(
  p_merchant_id uuid,
  p_member_id uuid,
  p_new_role text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  v_result := public.update_member_role(p_merchant_id, p_member_id, p_new_role, p_actor_user_id);
  perform public.append_audit_log(
    p_merchant_id,
    p_actor_user_id::text,
    'member.role_changed',
    jsonb_build_object('member_id', p_member_id, 'role', p_new_role)
  );
  return v_result;
end;
$function$;

create or replace function public.remove_member_audited(
  p_merchant_id uuid,
  p_member_id uuid,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  v_result := public.remove_member(p_merchant_id, p_member_id, p_actor_user_id);
  perform public.append_audit_log(
    p_merchant_id,
    p_actor_user_id::text,
    'member.removed',
    jsonb_build_object('member_id', p_member_id)
  );
  return v_result;
end;
$function$;

revoke all on function public.invite_member_audited(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.invite_member_audited(uuid, text, text, uuid) to service_role;
revoke all on function public.update_member_role_audited(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.update_member_role_audited(uuid, uuid, text, uuid) to service_role;
revoke all on function public.remove_member_audited(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_member_audited(uuid, uuid, uuid) to service_role;
