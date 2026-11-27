-- Supabase Auth memberships suite (20261127120000_supabase_auth_memberships).
--
-- One DO block that ALWAYS ends by raising an exception, so everything rolls
-- back. The message is the result: one character per test, 'P' = pass,
-- '[SQLSTATE]' or 'F' = fail.
-- Expected:  PPPPPPPPPPPPPPPPPPPPPP  (22: test 20 checks anon and authenticated)
--
--  1  create_merchant_for_user rejects a user without a confirmed e-mail (22023)
--  2  confirmed user becomes active owner; e-mail copied from auth.users, lower-cased
--  3  a user with an active membership cannot onboard twice (23505)
--  4  a non-member cannot invite (42501)
--  5  owner invites by e-mail -> 'invited' row with no user yet
--  6  re-inviting a pending address updates the role instead of duplicating
--  7  the owner role cannot be granted by invitation (22023)
--  8  invitee signs in with the confirmed address (any case) -> invite accepted
--  9  accepting again returns null (already active)
-- 10  inviting an address that is already an active member fails (P0001)
-- 11  the owner cannot be demoted via update_member_role (P0001)
-- 12  a non-admin actor cannot change roles (42501)
-- 13  owner changes a member's role
-- 14  the last owner cannot be removed (42501)
-- 15  owner removes a member -> status 'removed'
-- 16  a removed member can be re-invited
-- 17  an unconfirmed user cannot accept an invitation
-- 18  abort_merchant_onboarding refuses when the merchant has other members
-- 19  abort_merchant_onboarding deletes a fresh single-owner merchant
-- 20  anon / authenticated cannot execute accept_member_invite (42501)
-- 21  deleting the auth user cascades to its memberships
--
-- Usage: run in the Supabase SQL editor or psql as postgres.

do $$
declare
  r text := '';
  st text;
  v jsonb;
  mid uuid;
  mid2 uuid;
  member_id uuid;
  u_owner uuid := gen_random_uuid();
  u_unconfirmed uuid := gen_random_uuid();
  u_invitee uuid := gen_random_uuid();
  u_stranger uuid := gen_random_uuid();
  u_solo uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, email_confirmed_at, aud, role) values
    (u_owner, 'Owner.Test@Example.com', now(), 'authenticated', 'authenticated'),
    (u_unconfirmed, 'pending@example.com', null, 'authenticated', 'authenticated'),
    (u_invitee, 'INVITEE@example.com', now(), 'authenticated', 'authenticated'),
    (u_stranger, 'stranger@example.com', now(), 'authenticated', 'authenticated'),
    (u_solo, 'solo@example.com', now(), 'authenticated', 'authenticated');

  -- 1
  begin perform public.create_merchant_for_user(u_unconfirmed, 'AUTH T0', 'v1.test', null); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '22023' then 'P' else '[' || st || ']' end; end;

  -- 2
  v := public.create_merchant_for_user(u_owner, 'AUTH T1', 'v1.test', null);
  mid := (v ->> 'merchant_id')::uuid;
  r := r || case when exists (select 1 from public.merchant_memberships
    where merchant_id = mid and user_id = u_owner and role = 'owner' and status = 'active'
      and email = 'owner.test@example.com') then 'P' else 'F' end;

  -- 3
  begin perform public.create_merchant_for_user(u_owner, 'AUTH T1b', 'v1.test', null); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '23505' then 'P' else '[' || st || ']' end; end;

  -- 4
  begin perform public.invite_member(mid, 'x@example.com', 'analyst', u_stranger); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '42501' then 'P' else '[' || st || ']' end; end;

  -- 5
  v := public.invite_member(mid, '  Invitee@Example.com ', 'developer', u_owner);
  member_id := (v ->> 'id')::uuid;
  r := r || case when exists (select 1 from public.merchant_memberships
    where id = member_id and email = 'invitee@example.com' and status = 'invited' and user_id is null and role = 'developer') then 'P' else 'F' end;

  -- 6
  v := public.invite_member(mid, 'invitee@example.com', 'analyst', u_owner);
  r := r || case when (v ->> 'id')::uuid = member_id
    and (select count(*) from public.merchant_memberships where merchant_id = mid and email = 'invitee@example.com') = 1
    and (select role from public.merchant_memberships where id = member_id) = 'analyst' then 'P' else 'F' end;

  -- 7
  begin perform public.invite_member(mid, 'boss@example.com', 'owner', u_owner); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '22023' then 'P' else '[' || st || ']' end; end;

  -- 8
  v := public.accept_member_invite(u_invitee);
  r := r || case when (v ->> 'merchant_id')::uuid = mid and v ->> 'role' = 'analyst'
    and exists (select 1 from public.merchant_memberships where id = member_id and user_id = u_invitee and status = 'active' and accepted_at is not null)
    then 'P' else 'F' end;

  -- 9
  r := r || case when public.accept_member_invite(u_invitee) is null then 'P' else 'F' end;

  -- 10
  begin perform public.invite_member(mid, 'invitee@example.com', 'finance', u_owner); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = 'P0001' then 'P' else '[' || st || ']' end; end;

  -- 11
  begin
    perform public.update_member_role(mid, (select id from public.merchant_memberships where merchant_id = mid and user_id = u_owner), 'analyst', u_owner);
    r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = 'P0001' then 'P' else '[' || st || ']' end; end;

  -- 12
  begin perform public.update_member_role(mid, member_id, 'finance', u_invitee); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '42501' then 'P' else '[' || st || ']' end; end;

  -- 13
  perform public.update_member_role(mid, member_id, 'finance', u_owner);
  r := r || case when (select role from public.merchant_memberships where id = member_id) = 'finance' then 'P' else 'F' end;

  -- 14
  begin
    perform public.remove_member(mid, (select id from public.merchant_memberships where merchant_id = mid and user_id = u_owner), u_owner);
    r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st = '42501' then 'P' else '[' || st || ']' end; end;

  -- 15
  perform public.remove_member(mid, member_id, u_owner);
  r := r || case when (select status from public.merchant_memberships where id = member_id) = 'removed' then 'P' else 'F' end;

  -- 16
  v := public.invite_member(mid, 'invitee@example.com', 'operations', u_owner);
  r := r || case when (select status from public.merchant_memberships where id = member_id) = 'invited'
    and (select role from public.merchant_memberships where id = member_id) = 'operations' then 'P' else 'F' end;

  -- 17
  perform public.invite_member(mid, 'pending@example.com', 'analyst', u_owner);
  r := r || case when public.accept_member_invite(u_unconfirmed) is null
    and exists (select 1 from public.merchant_memberships where merchant_id = mid and email = 'pending@example.com' and status = 'invited' and user_id is null)
    then 'P' else 'F' end;

  -- 18
  v := public.abort_merchant_onboarding(mid, u_owner);
  r := r || case when (v ->> 'aborted')::boolean = false and exists (select 1 from public.merchants where id = mid) then 'P' else 'F' end;

  -- 19
  v := public.create_merchant_for_user(u_solo, 'AUTH T2', 'v1.test', null);
  mid2 := (v ->> 'merchant_id')::uuid;
  v := public.abort_merchant_onboarding(mid2, u_solo);
  r := r || case when (v ->> 'aborted')::boolean
    and not exists (select 1 from public.merchants where id = mid2)
    and not exists (select 1 from public.merchant_memberships where user_id = u_solo) then 'P' else 'F' end;

  -- 20
  begin
    set local role anon;
    perform public.accept_member_invite(u_invitee);
    reset role;
    r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st = '42501' then 'P' else '[' || st || ']' end; end;
  begin
    set local role authenticated;
    perform public.accept_member_invite(u_invitee);
    reset role;
    r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st = '42501' then 'P' else '[' || st || ']' end; end;

  -- 21
  delete from auth.users where id = u_stranger;
  perform public.invite_member(mid, 'stranger2@example.com', 'analyst', u_owner);
  delete from auth.users where id = u_owner;
  r := r || case when not exists (select 1 from public.merchant_memberships where user_id = u_owner) then 'P' else 'F' end;

  raise exception '%', r;
end $$;
