-- Exercise the first-user setup RPC under an authenticated Supabase-like request context.
BEGIN;
INSERT INTO auth.users(id) VALUES ('11111111-1111-4111-8111-111111111111') ON CONFLICT DO NOTHING;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);

DO $$
DECLARE
  first_setup record;
  retry_setup record;
  membership_count integer;
  site_count integer;
BEGIN
  SELECT * INTO first_setup FROM public.setup_initial_account(
    'CI Test Organisation', 'Commercial premises', 'Kenya',
    'CI Owner', 'ci-owner@example.test', '+254700000000',
    'CI Main Premises', '1 Test Street, Nairobi', '24-hour operations', 'Africa/Nairobi'
  );
  IF first_setup.created IS NOT TRUE THEN
    RAISE EXCEPTION 'first onboarding call did not create an organisation';
  END IF;

  SELECT * INTO retry_setup FROM public.setup_initial_account(
    'Should Be Ignored', 'Other', 'Uganda',
    'Other Owner', 'other@example.test', NULL,
    'Other Site', '2 Other Road, Kampala', 'Ignored details', 'Africa/Kampala'
  );
  IF retry_setup.created IS NOT FALSE
     OR retry_setup.tenant_id <> first_setup.tenant_id
     OR retry_setup.site_id <> first_setup.site_id THEN
    RAISE EXCEPTION 'onboarding retry was not idempotent';
  END IF;

END;
$;

RESET ROLE;
DO $
DECLARE
  tenant uuid;
  membership_count integer;
  site_count integer;
BEGIN
  SELECT tenant_id INTO tenant FROM public.tenant_members
    WHERE user_id = '11111111-1111-4111-8111-111111111111';
  SELECT count(*) INTO membership_count FROM public.tenant_members
    WHERE user_id = '11111111-1111-4111-8111-111111111111'
      AND tenant_id = tenant AND role = 'owner' AND status = 'active';
  SELECT count(*) INTO site_count FROM public.sites WHERE tenant_id = tenant;
  IF membership_count <> 1 OR site_count <> 1 THEN
    RAISE EXCEPTION 'owner membership or initial site was not created exactly once';
  END IF;
END;
$;
ROLLBACK;
