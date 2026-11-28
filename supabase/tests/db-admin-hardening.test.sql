-- Melyqra onboarding / admin / privilege-hardening suite.
--
-- Runs as one DO block that ALWAYS ends by raising an exception, so the whole
-- transaction rolls back and nothing persists. The exception message is the
-- result: one character per test, 'P' = pass, '[SQLSTATE]' or 'F' = fail.
-- Expected:  PPPPPPPPPPPP|PPPPPPPP
--
--  1  create_merchant_for_user creates merchant + active owner membership
--  2  a user with an active membership cannot onboard twice (23505)
--  3  destination type 'till' is rejected (DB enum is paybill|buygoods)
--  4  buygoods with a 4-digit shortcode is accepted
--  5  duplicate (merchant, type, shortcode) rejected (23505 -> API 409)
--  6  append_audit_log writes an audit row
--  7  service_role can INSERT into api_request_logs
--  8  api_request_logs status_code outside 100-599 rejected
--  9  api_request_logs unknown HTTP method rejected
-- 10  service_role cannot UPDATE api_request_logs (42501)
-- 11  service_role cannot DELETE api_request_logs (42501)
-- 12  authenticated cannot read api_request_logs (42501)
--  |  ---- privilege hardening (20261126233000) ----
-- 13  anon cannot TRUNCATE payment_events
-- 14  authenticated cannot TRUNCATE audit_logs
-- 15  service_role cannot UPDATE audit_logs
-- 16  service_role cannot TRUNCATE payment_events
-- 17  even the table owner cannot UPDATE audit_logs (trigger, P0001)
-- 18  even the table owner cannot DELETE audit_logs (trigger, P0001)
-- 19  anon has no SELECT on payments
-- 20  service_role keeps the writes the Edge Functions need
--     (audit insert, payments/webhook_deliveries update)
--
-- Usage: run in the Supabase SQL editor or psql as postgres.

do $$
declare r text := ''; v jsonb; mid uuid; st text; uid uuid := '0a0a0a0a-0000-4000-8000-0000000000b1';
begin
  insert into auth.users (id, email, email_confirmed_at, aud, role) values (uid, 'onb@example.com', now(), 'authenticated', 'authenticated');
  v := public.create_merchant_for_user(uid, 'ONB TEST', 'v1.test.envelope', null);
  mid := (v->>'merchant_id')::uuid;
  r := r || case when exists(select 1 from public.merchant_memberships where merchant_id=mid and user_id=uid and role='owner' and status='active') then 'P' else 'F' end;

  begin perform public.create_merchant_for_user(uid, 'ONB TEST 2', 'v1.x', null); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='23505' then 'P' else '['||st||']' end; end;

  begin insert into public.destinations(id,merchant_id,type,shortcode,passkey_encrypted) values ('dst_t1',mid,'till','1234','v1.pk'); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='23514' then 'P' else '['||st||']' end; end;

  insert into public.destinations(id,merchant_id,type,shortcode,passkey_encrypted,status) values ('dst_t2',mid,'buygoods','1234','v1.pk','active');
  r := r || 'P';

  begin insert into public.destinations(id,merchant_id,type,shortcode,passkey_encrypted) values ('dst_t3',mid,'buygoods','1234','v1.pk'); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='23505' then 'P' else '['||st||']' end; end;

  perform public.append_audit_log(mid, uid::text, 'merchant.created', '{"name":"ONB TEST"}'::jsonb);
  r := r || case when exists(select 1 from public.audit_logs where merchant_id=mid and action='merchant.created') then 'P' else 'F' end;

  set local role service_role;
  insert into public.api_request_logs(merchant_id,endpoint,method,status_code,latency_ms) values (mid,'/payment-intents','POST',201,42);
  reset role;
  r := r || 'P';

  begin insert into public.api_request_logs(merchant_id,endpoint,method,status_code) values (mid,'/x','POST',600); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='23514' then 'P' else '['||st||']' end; end;

  begin insert into public.api_request_logs(merchant_id,endpoint,method,status_code) values (mid,'/x','FOO',200); r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='23514' then 'P' else '['||st||']' end; end;

  begin set local role service_role; update public.api_request_logs set status_code=200 where merchant_id=mid; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin set local role service_role; delete from public.api_request_logs where merchant_id=mid; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin set local role authenticated; perform count(*) from public.api_request_logs; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  r := r || '|';

  begin set local role anon; truncate public.payment_events; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin set local role authenticated; truncate public.audit_logs; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin set local role service_role; update public.audit_logs set action='x' where merchant_id=mid; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin set local role service_role; truncate public.payment_events; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  begin update public.audit_logs set action='x' where merchant_id=mid; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='P0001' then 'P' else '['||st||']' end; end;

  begin delete from public.audit_logs where merchant_id=mid; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; r := r || case when st='P0001' then 'P' else '['||st||']' end; end;

  begin set local role anon; perform count(*) from public.payments; reset role; r := r || 'F';
  exception when others then get stacked diagnostics st = returned_sqlstate; reset role; r := r || case when st='42501' then 'P' else '['||st||']' end; end;

  set local role service_role;
  insert into public.audit_logs(merchant_id,actor,action) values (mid,'svc','probe');
  update public.payments set updated_at=updated_at where false;
  update public.webhook_deliveries set attempts=attempts where false;
  reset role;
  r := r || 'P';

  -- 21  audited merchant secret rebind updates the envelope and writes an audit row
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform public.rebind_merchant_secret_audited(mid, 'v1.bound.envelope', uid);
  r := r || case when (select signing_secret_encrypted from public.merchants where id=mid) = 'v1.bound.envelope'
    and exists(select 1 from public.audit_logs where merchant_id=mid and action='merchant.signing_secret_rebound') then 'P' else 'F' end;
  perform set_config('request.jwt.claim.role', 'postgres', true);

  -- Deliberate abort: reports results AND guarantees rollback.
  raise exception '%', r;
end $$;
