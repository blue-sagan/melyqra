-- Melyqra tenant-isolation and immutability suite.
--
-- Runs entirely inside a transaction and ROLLS BACK, so it leaves no data
-- behind and can be run against a staging or production database safely.
-- It proves, at the SQL boundary:
--   T1  a merchant cannot create intents against another merchant's destination
--   T2  a merchant cannot refund another merchant's payment
--   T3  a merchant cannot revoke another merchant's API key
--   T4a a non-privileged member cannot change roles
--   T4b the owner role cannot be assigned directly or invited
--   T5/T6 payment_events are append-only (UPDATE and DELETE blocked)
--   T7  the same idempotency key used by a different merchant is isolated
--       (idempotency is scoped per (merchant_id, idempotency_key))
--
-- Usage (psql or Supabase SQL editor, service-role connection):
--   \i supabase/tests/db-isolation.test.sql
-- Expect every line to end with PASS.

begin;

-- ===== Fixture: merchant A (existing first merchant) + merchant B =====
insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('aaaaaaaa-0000-4000-8000-000000000789', 'owner@example.com', now(), 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-4000-8000-00000000000b', 'b@example.com', now(), 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-4000-8000-0000000000de', 'bdev@example.com', now(), 'authenticated', 'authenticated')
on conflict (id) do nothing;

insert into public.merchant_memberships (merchant_id, user_id, email, role, status)
select m.id, 'aaaaaaaa-0000-4000-8000-000000000789'::uuid, 'owner@example.com', 'owner', 'active' from public.merchants m order by m.created_at limit 1
on conflict do nothing;

insert into public.merchants (id, name, status, signing_secret_encrypted)
values ('11111111-1111-1111-1111-111111111111', 'ISOLATION-TEST-MERCHANT-B', 'active', 'enc-test-b')
on conflict (id) do update set status='active';

insert into public.merchant_memberships (id, merchant_id, user_id, email, role, status)
values
  ('b0000000-0000-4000-8000-000000000001', '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-4000-8000-00000000000b', 'b@example.com', 'owner', 'active'),
  ('b0000000-0000-4000-8000-000000000002', '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-4000-8000-0000000000de', 'bdev@example.com', 'developer', 'active')
on conflict do nothing;

insert into public.destinations (id, merchant_id, type, shortcode, account_reference, passkey_encrypted)
values
  ('ISO-DA-1', (select merchant_id from public.merchant_memberships where user_id='aaaaaaaa-0000-4000-8000-000000000789' limit 1), 'paybill', '174379', 'A', 'pk-a'),
  ('ISO-DB-1', '11111111-1111-1111-1111-111111111111', 'paybill', '174380', 'B', 'pk-b')
on conflict (id) do nothing;

create temp table iso_ctx as
select
  (select merchant_id from public.merchant_memberships where user_id='aaaaaaaa-0000-4000-8000-000000000789' limit 1) as a_merchant,
  '11111111-1111-1111-1111-111111111111'::uuid as b_merchant;

create temp table iso_payment as
select (public.create_payment_intent(
  (select a_merchant from iso_ctx), 'ISO-DA-1', 'iso-idem-0001',
  encode(sha256(convert_to('iso-a','UTF8')),'hex'),
  100, '254712345678', 'ISOREF', 'iso-001', 'isolation test'
)->>'payment_id') as payment_id;

create temp table iso_key as
select (public.create_api_key(
  (select a_merchant from iso_ctx), 'iso key', array['payments:read'], 'test', 'aaaaaaaa-0000-4000-8000-000000000789'
)->>'id')::uuid as key_id;

-- ===== Harness: assert a statement raises a specific SQLSTATE =====
create function pg_temp.iso_expect_error(p_label text, p_expected text, p_stmt text) returns text
language plpgsql as $fn$
declare
  v_state text;
begin
  begin
    execute p_stmt;
    return p_label || ': FAIL (no error raised)';
  exception when others then
    v_state := SQLSTATE;
    if v_state = p_expected then
      return p_label || ': PASS (' || v_state || ')';
    end if;
    return p_label || ': FAIL (got ' || v_state || ', wanted ' || p_expected || ')';
  end;
end;
$fn$;

create function pg_temp.iso_expect_ok(p_label text, p_stmt text) returns text
language plpgsql as $fn$
begin
  begin
    execute p_stmt;
    return p_label || ': PASS';
  exception when others then
    return p_label || ': FAIL (' || SQLSTATE || ' ' || SQLERRM || ')';
  end;
end;
$fn$;

-- ===== Tests =====
select
  pg_temp.iso_expect_error('T1_B_uses_A_destination', '22023',
    format('select public.create_payment_intent(%L::uuid, ''ISO-DA-1'', ''iso-idem-B1'', %L, 100, ''254712345678'', ''ISO-B1'', ''iso-b1'', ''cross tenant'')',
      (select b_merchant::text from iso_ctx), encode(sha256(convert_to('iso-b1','UTF8')),'hex'))) as result
union all
select
  pg_temp.iso_expect_error('T2_B_refunds_A_payment', 'P0001',
    format('select public.request_refund(%L::uuid, %L, 100, ''cross'', ''bbbbbbbb-0000-4000-8000-00000000000b'')',
      (select b_merchant::text from iso_ctx), (select payment_id from iso_payment)))
union all
select
  pg_temp.iso_expect_error('T3_B_revokes_A_key', 'P0001',
    format('select public.revoke_api_key(%L::uuid, %L::uuid, ''bbbbbbbb-0000-4000-8000-00000000000b'')',
      (select b_merchant::text from iso_ctx), (select key_id::text from iso_key)))
union all
select
  pg_temp.iso_expect_error('T4a_developer_cannot_set_roles', '42501',
    'select public.update_member_role(''11111111-1111-1111-1111-111111111111''::uuid, ''b0000000-0000-4000-8000-000000000001''::uuid, ''admin'', ''bbbbbbbb-0000-4000-8000-0000000000de''::uuid)')
union all
select
  pg_temp.iso_expect_error('T4b_owner_cannot_assign_owner_role_directly', '22023',
    'select public.update_member_role(''11111111-1111-1111-1111-111111111111''::uuid, ''b0000000-0000-4000-8000-000000000002''::uuid, ''owner'', ''bbbbbbbb-0000-4000-8000-00000000000b''::uuid)')
union all
select
  pg_temp.iso_expect_error('T4c_owner_cannot_invite_owner', '22023',
    'select public.invite_member(''11111111-1111-1111-1111-111111111111''::uuid, ''new@example.com'', ''owner'', ''bbbbbbbb-0000-4000-8000-00000000000b''::uuid)')
union all
select
  pg_temp.iso_expect_error('T5_update_payment_event', 'P0001',
    format('update public.payment_events set event_type=''tampered'' where payment_id=%L',
      (select payment_id from iso_payment)))
union all
select
  pg_temp.iso_expect_error('T6_delete_payment_event', 'P0001',
    format('delete from public.payment_events where payment_id=%L',
      (select payment_id from iso_payment)))
union all
select
  pg_temp.iso_expect_ok('T7_same_idem_key_other_merchant_isolated',
    format('select public.create_payment_intent(%L::uuid, ''ISO-DB-1'', ''iso-idem-0001'', %L, 100, ''254712345678'', ''ISO-B2'', ''iso-b2'', ''per-merchant idempotency'')',
      (select b_merchant::text from iso_ctx), encode(sha256(convert_to('iso-b2','UTF8')),'hex')));

-- Everything above is undone; nothing persists.
rollback;
