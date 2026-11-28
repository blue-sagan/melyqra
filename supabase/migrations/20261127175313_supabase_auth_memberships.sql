-- Replace Clerk identities with Supabase Auth users.
--
-- merchant_memberships.clerk_user_id (free text) becomes user_id, a real
-- foreign key to auth.users. Invitations are addressed by e-mail and claimed
-- automatically the first time the invitee signs in with that *confirmed*
-- address (accept_member_invite). Every identity-bearing RPC reads the e-mail
-- from auth.users itself instead of trusting a caller-supplied value.
--
-- Guarded: aborts if any membership rows exist, because Clerk ids cannot be
-- mapped to Supabase user ids automatically.

do $guard$
begin
  if exists (select 1 from public.merchant_memberships) then
    raise exception 'merchant_memberships is not empty; map Clerk ids to auth.users manually before applying'
      using errcode = 'P0001';
  end if;
end;
$guard$;

drop function if exists public.create_merchant_for_user(text, text, text, text, text);
drop function if exists public.invite_member(uuid, text, text, text, text);
drop function if exists public.update_member_role(uuid, text, text, text);
drop function if exists public.remove_member(uuid, text);

alter table public.merchant_memberships drop constraint if exists merchant_memberships_merchant_id_clerk_user_id_key;
drop index if exists public.merchant_memberships_clerk_idx;
alter table public.merchant_memberships drop column if exists clerk_user_id;

alter table public.merchant_memberships
  add column user_id uuid references auth.users (id) on delete cascade;

-- Only a pending invitation may exist without a linked user.
alter table public.merchant_memberships
  add constraint merchant_memberships_user_required check (status = 'invited' or user_id is not null);
-- E-mail is the invitation address; store it canonically.
alter table public.merchant_memberships
  add constraint merchant_memberships_email_canonical check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');

create unique index merchant_memberships_merchant_user_key
  on public.merchant_memberships (merchant_id, user_id) where user_id is not null;
create unique index merchant_memberships_merchant_email_key
  on public.merchant_memberships (merchant_id, email);
-- The request context resolves exactly one active workspace per user.
create unique index merchant_memberships_one_active_per_user
  on public.merchant_memberships (user_id) where status = 'active';
create index merchant_memberships_pending_email_idx
  on public.merchant_memberships (email) where status = 'invited';

comment on column public.merchant_memberships.user_id is 'auth.users id; null only while status = invited';

-- ---------------------------------------------------------------------------
-- Onboarding: the signed-in user creates a merchant and becomes its owner.
-- ---------------------------------------------------------------------------
create function public.create_merchant_for_user(
  p_user_id uuid,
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
  v_email text;
  v_merchant_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select lower(btrim(u.email)) into v_email
    from auth.users u
    where u.id = p_user_id and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'confirmed user required' using errcode = '22023';
  end if;
  if p_signing_secret_encrypted is null or p_signing_secret_encrypted !~ '^v1\.' then
    raise exception 'encrypted signing secret required' using errcode = '22023';
  end if;
  if exists (select 1 from public.merchant_memberships where user_id = p_user_id and status = 'active') then
    raise exception 'user already has a merchant' using errcode = '23505';
  end if;

  insert into public.merchants (name, webhook_url, signing_secret_encrypted)
    values (p_name, nullif(p_webhook_url, ''), p_signing_secret_encrypted)
    returning id into v_merchant_id;

  insert into public.merchant_memberships (merchant_id, user_id, email, role, status, accepted_at)
    values (v_merchant_id, p_user_id, v_email, 'owner', 'active', now());

  return jsonb_build_object('merchant_id', v_merchant_id);
end;
$body$;

-- Undo a just-created merchant when a later onboarding step fails. Only the
-- sole owner may abort, only within 15 minutes, and only before any payment
-- exists. (remove_member cannot do this: it protects the last owner.)
create function public.abort_merchant_onboarding(p_merchant_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  delete from public.merchants m
    where m.id = p_merchant_id
      and m.created_at > now() - interval '15 minutes'
      and exists (select 1 from public.merchant_memberships mm
                  where mm.merchant_id = m.id and mm.user_id = p_user_id and mm.role = 'owner')
      and (select count(*) from public.merchant_memberships mm where mm.merchant_id = m.id) = 1
      and not exists (select 1 from public.payments p where p.merchant_id = m.id);
  return jsonb_build_object('aborted', found);
end;
$body$;

-- ---------------------------------------------------------------------------
-- Invitations (by e-mail) and their automatic acceptance.
-- ---------------------------------------------------------------------------
create function public.invite_member(
  p_merchant_id uuid,
  p_email text,
  p_role text,
  p_invited_by uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_email text := lower(btrim(p_email));
  v_inviter uuid;
  v_member_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('admin', 'developer', 'finance', 'operations', 'analyst') then
    raise exception 'invalid or non-invitable role' using errcode = '22023';
  end if;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  select id into v_inviter from public.merchant_memberships
    where merchant_id = p_merchant_id and user_id = p_invited_by and status = 'active'
      and role in ('owner', 'admin');
  if not found then
    raise exception 'inviter lacks permission' using errcode = '42501';
  end if;

  insert into public.merchant_memberships (merchant_id, email, role, status, invited_by)
    values (p_merchant_id, v_email, p_role, 'invited', v_inviter)
  on conflict (merchant_id, email) do update
    set role = excluded.role, status = 'invited', invited_by = excluded.invited_by,
        accepted_at = null, updated_at = now()
    where public.merchant_memberships.status in ('invited', 'removed')
  returning id into v_member_id;

  if v_member_id is null then
    raise exception 'already a member' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', v_member_id, 'email', v_email, 'role', p_role, 'status', 'invited');
end;
$body$;

-- Called on every authenticated request that finds no active membership.
-- Claims the newest pending invitation addressed to the user's confirmed
-- e-mail. Returns null when there is nothing to accept.
create function public.accept_member_invite(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_email text;
  v_member public.merchant_memberships%rowtype;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  select lower(btrim(u.email)) into v_email
    from auth.users u
    where u.id = p_user_id and u.email_confirmed_at is not null;
  if v_email is null then
    return null;
  end if;
  if exists (select 1 from public.merchant_memberships where user_id = p_user_id and status = 'active') then
    return null;
  end if;

  update public.merchant_memberships mm
    set user_id = p_user_id, status = 'active', accepted_at = now(), updated_at = now()
    where mm.id = (
      select id from public.merchant_memberships
        where email = v_email and status = 'invited'
          and (user_id is null or user_id = p_user_id)
        order by updated_at desc
        limit 1
        for update skip locked
    )
    returning mm.* into v_member;
  if not found then
    return null;
  end if;
  return jsonb_build_object('merchant_id', v_member.merchant_id, 'role', v_member.role);
end;
$body$;

-- ---------------------------------------------------------------------------
-- Member administration, addressed by membership id (invited rows have no
-- user yet). Owners can never be demoted or removed through these paths
-- except that a non-last owner may be removed.
-- ---------------------------------------------------------------------------
create function public.update_member_role(
  p_merchant_id uuid,
  p_member_id uuid,
  p_new_role text,
  p_actor_user_id uuid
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
  if p_new_role is null or p_new_role not in ('admin', 'developer', 'finance', 'operations', 'analyst') then
    raise exception 'role cannot be assigned directly' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.merchant_memberships
    where merchant_id = p_merchant_id and user_id = p_actor_user_id and status = 'active'
      and role in ('owner', 'admin')
  ) then
    raise exception 'actor lacks permission' using errcode = '42501';
  end if;

  update public.merchant_memberships
    set role = p_new_role, updated_at = now()
    where merchant_id = p_merchant_id and id = p_member_id
      and status in ('active', 'invited') and role <> 'owner';
  if not found then
    raise exception 'member not found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('ok', true);
end;
$body$;

create function public.remove_member(
  p_merchant_id uuid,
  p_member_id uuid,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_target public.merchant_memberships%rowtype;
  v_owners integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.merchant_memberships
    where merchant_id = p_merchant_id and user_id = p_actor_user_id and status = 'active'
      and role in ('owner', 'admin')
  ) then
    raise exception 'actor lacks permission' using errcode = '42501';
  end if;
  select * into v_target from public.merchant_memberships
    where merchant_id = p_merchant_id and id = p_member_id and status <> 'removed'
    for update;
  if not found then
    raise exception 'member not found' using errcode = 'P0001';
  end if;
  if v_target.role = 'owner' and v_target.status = 'active' then
    select count(*) into v_owners from public.merchant_memberships
      where merchant_id = p_merchant_id and role = 'owner' and status = 'active';
    if v_owners <= 1 then
      raise exception 'cannot remove the last owner' using errcode = '42501';
    end if;
  end if;

  update public.merchant_memberships
    set status = 'removed', updated_at = now()
    where id = v_target.id;
  return jsonb_build_object('ok', true);
end;
$body$;

revoke all on function public.create_merchant_for_user(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.create_merchant_for_user(uuid, text, text, text) to service_role;
revoke all on function public.abort_merchant_onboarding(uuid, uuid) from public, anon, authenticated;
grant execute on function public.abort_merchant_onboarding(uuid, uuid) to service_role;
revoke all on function public.invite_member(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.invite_member(uuid, text, text, uuid) to service_role;
revoke all on function public.accept_member_invite(uuid) from public, anon, authenticated;
grant execute on function public.accept_member_invite(uuid) to service_role;
revoke all on function public.update_member_role(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.update_member_role(uuid, uuid, text, uuid) to service_role;
revoke all on function public.remove_member(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_member(uuid, uuid, uuid) to service_role;
