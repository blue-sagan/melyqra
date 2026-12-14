-- Integration test for the per-camera voice cooldown upsert used by rust-escalator.
-- Runs inside a transaction so the temporary tenant/camera/incidents never persist.
BEGIN;

DO $cooldown_test$
DECLARE
  v_tenant_id uuid := gen_random_uuid();
  v_site_id uuid := gen_random_uuid();
  v_camera_id uuid := gen_random_uuid();
  v_first_incident_id uuid := gen_random_uuid();
  v_second_incident_id uuid := gen_random_uuid();
  v_claimed_camera_id uuid;
  v_now timestamptz;
  v_cutoff timestamptz;
BEGIN
  INSERT INTO public.tenants (id, name, slug, timezone)
  VALUES (v_tenant_id, 'Cooldown integration test', 'cooldown-test-' || v_tenant_id::text, 'UTC');

  INSERT INTO public.sites (id, tenant_id, name, timezone)
  VALUES (v_site_id, v_tenant_id, 'Cooldown test site', 'UTC');

  INSERT INTO public.cameras (id, tenant_id, site_id, name, rtsp_url_ciphertext)
  VALUES (v_camera_id, v_tenant_id, v_site_id, 'Cooldown test camera', decode('00', 'hex'));

  INSERT INTO public.incidents (
    id, tenant_id, site_id, camera_id, severity, event_type, description, confidence, detected_at
  )
  VALUES
    (v_first_incident_id, v_tenant_id, v_site_id, v_camera_id, 'high', 'test', 'first cooldown test', 1, now()),
    (v_second_incident_id, v_tenant_id, v_site_id, v_camera_id, 'high', 'test', 'second cooldown test', 1, now());

  -- The first incident must reserve the cooldown.
  v_now := clock_timestamp();
  v_cutoff := v_now - interval '300 seconds';
  INSERT INTO public.camera_voice_cooldowns AS cooldown
    (tenant_id, camera_id, last_triggered_at, cooldown_seconds, last_incident_id)
  VALUES (v_tenant_id, v_camera_id, v_now, 300, v_first_incident_id)
  ON CONFLICT (tenant_id, camera_id) DO UPDATE SET
    last_triggered_at = EXCLUDED.last_triggered_at,
    cooldown_seconds = EXCLUDED.cooldown_seconds,
    last_incident_id = EXCLUDED.last_incident_id
  WHERE cooldown.last_triggered_at <= v_cutoff
  RETURNING camera_id INTO v_claimed_camera_id;

  IF NOT FOUND OR v_claimed_camera_id IS DISTINCT FROM v_camera_id THEN
    RAISE EXCEPTION 'first camera cooldown claim should succeed';
  END IF;

  -- A second incident from the same camera must be suppressed inside the window.
  v_now := clock_timestamp();
  v_cutoff := v_now - interval '300 seconds';
  v_claimed_camera_id := NULL;
  INSERT INTO public.camera_voice_cooldowns AS cooldown
    (tenant_id, camera_id, last_triggered_at, cooldown_seconds, last_incident_id)
  VALUES (v_tenant_id, v_camera_id, v_now, 300, v_second_incident_id)
  ON CONFLICT (tenant_id, camera_id) DO UPDATE SET
    last_triggered_at = EXCLUDED.last_triggered_at,
    cooldown_seconds = EXCLUDED.cooldown_seconds,
    last_incident_id = EXCLUDED.last_incident_id
  WHERE cooldown.last_triggered_at <= v_cutoff
  RETURNING camera_id INTO v_claimed_camera_id;

  IF FOUND THEN
    RAISE EXCEPTION 'camera cooldown allowed a repeat call before expiry';
  END IF;

  -- Once the previous window has expired, a new incident may reserve it.
  UPDATE public.camera_voice_cooldowns
  SET last_triggered_at = clock_timestamp() - interval '301 seconds'
  WHERE tenant_id = v_tenant_id AND camera_id = v_camera_id;

  v_now := clock_timestamp();
  v_cutoff := v_now - interval '300 seconds';
  INSERT INTO public.camera_voice_cooldowns AS cooldown
    (tenant_id, camera_id, last_triggered_at, cooldown_seconds, last_incident_id)
  VALUES (v_tenant_id, v_camera_id, v_now, 300, v_second_incident_id)
  ON CONFLICT (tenant_id, camera_id) DO UPDATE SET
    last_triggered_at = EXCLUDED.last_triggered_at,
    cooldown_seconds = EXCLUDED.cooldown_seconds,
    last_incident_id = EXCLUDED.last_incident_id
  WHERE cooldown.last_triggered_at <= v_cutoff
  RETURNING camera_id INTO v_claimed_camera_id;

  IF NOT FOUND OR v_claimed_camera_id IS DISTINCT FROM v_camera_id THEN
    RAISE EXCEPTION 'camera cooldown did not reopen after expiry';
  END IF;
END
$cooldown_test$;

ROLLBACK;
