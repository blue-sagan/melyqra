-- SmartPremises AI schema for Supabase PostgreSQL 17 + pgvector.
-- Supabase-managed extensions are installed in the extensions schema.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

DO $$ BEGIN
  CREATE TYPE incident_severity AS ENUM ('low', 'medium', 'high', 'critical');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE incident_status AS ENUM ('open', 'acknowledged', 'resolved', 'false_positive');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE attendance_type AS ENUM ('clock_in', 'clock_out');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Keys are random 256-bit values; only SHA-256 hashes are stored.
CREATE TABLE IF NOT EXISTS api_keys (
  key_hash bytea PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'edge', 'worker')),
  scopes text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS api_keys_tenant_idx ON api_keys(tenant_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'Africa/Nairobi',
  is_closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  name text NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  clock_in_start time NOT NULL DEFAULT '06:00',
  clock_in_end time NOT NULL DEFAULT '11:00',
  clock_out_start time NOT NULL DEFAULT '15:00',
  grace_minutes integer NOT NULL DEFAULT 10 CHECK (grace_minutes BETWEEN 0 AND 240),
  minimum_gap_minutes integer NOT NULL DEFAULT 240 CHECK (minimum_gap_minutes BETWEEN 0 AND 1440),
  weekdays smallint[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6]::smallint[],
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, site_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS cameras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  name text NOT NULL,
  location_label text,
  -- AES-256-GCM ciphertext; plaintext RTSP credentials are never returned to the dashboard.
  rtsp_url_ciphertext bytea NOT NULL,
  sample_fps smallint NOT NULL DEFAULT 2 CHECK (sample_fps BETWEEN 1 AND 5),
  enabled boolean NOT NULL DEFAULT true,
  attendance_camera boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, site_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('restricted', 'tripwire', 'attendance_entry', 'attendance_exit')),
  -- Polygon is an array of normalized {x,y} points in [0,1].
  polygon jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Tripwire is exactly two normalized {x,y} points.
  tripwire jsonb,
  severity incident_severity NOT NULL DEFAULT 'high',
  cooldown_seconds integer NOT NULL DEFAULT 300 CHECK (cooldown_seconds BETWEEN 1 AND 86400),
  armed_only boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS alert_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  name text NOT NULL DEFAULT 'Default policy',
  minimum_voice_severity incident_severity NOT NULL DEFAULT 'high',
  quiet_start time NOT NULL DEFAULT '21:00',
  quiet_end time NOT NULL DEFAULT '06:00',
  voice_timeout_seconds integer NOT NULL DEFAULT 20 CHECK (voice_timeout_seconds BETWEEN 5 AND 120),
  camera_cooldown_seconds integer NOT NULL DEFAULT 300 CHECK (camera_cooldown_seconds BETWEEN 30 AND 86400),
  enabled boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, site_id)
);

CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  shift_id uuid,
  employee_code text NOT NULL,
  full_name text NOT NULL,
  department text,
  email text,
  phone text,
  active boolean NOT NULL DEFAULT true,
  hired_at date,
  exited_at date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shifts(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, site_id, employee_code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS biometric_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  consent_purpose text NOT NULL,
  policy_version text NOT NULL,
  lawful_basis text NOT NULL,
  consent_granted boolean NOT NULL DEFAULT false,
  consented_at timestamptz,
  withdrawn_at timestamptz,
  recorded_by text NOT NULL,
  notice_delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id) ON DELETE CASCADE,
  CHECK ((consent_granted = false) OR (consented_at IS NOT NULL)),
  CHECK (withdrawn_at IS NULL OR consent_granted = true),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS employee_face_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  consent_id uuid NOT NULL,
  model_id text NOT NULL,
  embedding extensions.vector(512) NOT NULL,
  quality_score real NOT NULL CHECK (quality_score BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, consent_id) REFERENCES biometric_consents(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, employee_id, model_id)
);

CREATE OR REPLACE FUNCTION assert_active_biometric_consent()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM biometric_consents c
    WHERE c.id = NEW.consent_id
      AND c.tenant_id = NEW.tenant_id
      AND c.employee_id = NEW.employee_id
      AND c.consent_granted = true
      AND c.withdrawn_at IS NULL
  ) THEN
    RAISE EXCEPTION 'active biometric consent is required before storing an embedding';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS face_embedding_requires_consent ON employee_face_embeddings;
CREATE TRIGGER face_embedding_requires_consent
BEFORE INSERT OR UPDATE OF consent_id, employee_id ON employee_face_embeddings
FOR EACH ROW EXECUTE FUNCTION assert_active_biometric_consent();

CREATE OR REPLACE FUNCTION purge_embeddings_on_consent_withdrawal()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.withdrawn_at IS NOT NULL AND OLD.withdrawn_at IS NULL THEN
    DELETE FROM employee_face_embeddings
    WHERE tenant_id = NEW.tenant_id AND employee_id = NEW.employee_id AND consent_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consent_withdrawal_purges_embeddings ON biometric_consents;
CREATE TRIGGER consent_withdrawal_purges_embeddings
AFTER UPDATE OF withdrawn_at ON biometric_consents
FOR EACH ROW EXECUTE FUNCTION purge_embeddings_on_consent_withdrawal();

CREATE INDEX IF NOT EXISTS employee_face_embeddings_cosine_idx
ON employee_face_embeddings USING hnsw (embedding extensions.vector_cosine_ops);

CREATE TABLE IF NOT EXISTS attendance_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  camera_id uuid,
  attendance_type attendance_type NOT NULL,
  observed_at timestamptz NOT NULL,
  local_work_date date NOT NULL,
  similarity real NOT NULL CHECK (similarity BETWEEN -1 AND 1),
  liveness_score real,
  verification_status text NOT NULL DEFAULT 'verified'
    CHECK (verification_status IN ('verified', 'needs_review', 'rejected', 'manual_override')),
  source text NOT NULL DEFAULT 'biometric',
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS attendance_logs_tenant_date_idx ON attendance_logs(tenant_id, site_id, local_work_date);
CREATE INDEX IF NOT EXISTS attendance_logs_employee_time_idx ON attendance_logs(tenant_id, employee_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  camera_id uuid NOT NULL,
  zone_id uuid,
  severity incident_severity NOT NULL,
  status incident_status NOT NULL DEFAULT 'open',
  event_type text NOT NULL,
  description text NOT NULL,
  confidence real NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  snapshot_key text,
  clip_key text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  detected_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, zone_id) REFERENCES zones(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS incidents_tenant_created_idx ON incidents(tenant_id, site_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS incidents_open_idx ON incidents(tenant_id, site_id, severity) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS incident_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL,
  snapshot_bytes bytea,
  clip_bytes bytea,
  mime_type text NOT NULL DEFAULT 'image/jpeg',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incidents(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, incident_id)
);
CREATE INDEX IF NOT EXISTS incident_evidence_tenant_incident_idx
  ON incident_evidence(tenant_id, incident_id);

CREATE TABLE IF NOT EXISTS camera_voice_cooldowns (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  camera_id uuid NOT NULL,
  last_triggered_at timestamptz NOT NULL DEFAULT now(),
  cooldown_seconds integer NOT NULL DEFAULT 300
    CHECK (cooldown_seconds BETWEEN 30 AND 86400),
  last_incident_id uuid,
  PRIMARY KEY (tenant_id, camera_id),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, last_incident_id)
    REFERENCES incidents(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS camera_voice_cooldowns_last_triggered_idx
  ON camera_voice_cooldowns(last_triggered_at);
CREATE INDEX IF NOT EXISTS camera_voice_cooldowns_tenant_incident_idx
  ON camera_voice_cooldowns(tenant_id, last_incident_id);

CREATE TABLE IF NOT EXISTS escalation_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  display_name text NOT NULL,
  role_name text NOT NULL,
  phone_e164 text,
  email text,
  voip_target text,
  sequence_order smallint NOT NULL CHECK (sequence_order BETWEEN 1 AND 20),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, site_id, sequence_order),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS escalation_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL,
  contact_id uuid,
  channel text NOT NULL CHECK (channel IN ('web_rtc', 'telegram_bridge', 'africas_talking', 'twilio')),
  attempt_number smallint NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'ringing', 'answered', 'unanswered', 'failed', 'acknowledged')),
  provider_reference text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  response_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incidents(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES escalation_contacts(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS escalation_attempts_incident_idx ON escalation_attempts(tenant_id, incident_id, started_at);

CREATE TABLE IF NOT EXISTS event_outbox (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL,
  event_type text NOT NULL DEFAULT 'incident.created',
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incidents(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS event_outbox_pending_idx ON event_outbox(available_at, id) WHERE status IN ('pending', 'failed');

CREATE TABLE IF NOT EXISTS edge_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  name text NOT NULL,
  last_seen_at timestamptz,
  version text,
  enabled boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth_secret text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES escalation_contacts(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, endpoint)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  actor text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS schema_metadata (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO schema_metadata(version) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_metadata ENABLE ROW LEVEL SECURITY;

-- Tenant isolation. API transactions set app.tenant_id before accessing tenant-owned tables.
CREATE OR REPLACE FUNCTION app_current_tenant_id()
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'api_keys','sites','shifts','cameras','zones','alert_policies','employees',
    'biometric_consents','employee_face_embeddings','attendance_logs',
    'incidents','incident_evidence','camera_voice_cooldowns',
    'escalation_contacts','escalation_attempts','event_outbox',
    'edge_nodes','push_subscriptions','audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id())',
      t
    );
  END LOOP;
END $$;


CREATE OR REPLACE FUNCTION public.purge_embeddings_on_employee_exit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.exited_at IS NOT NULL AND OLD.exited_at IS NULL THEN
    DELETE FROM public.employee_face_embeddings
    WHERE tenant_id = NEW.tenant_id AND employee_id = NEW.id;

    UPDATE public.biometric_consents
    SET withdrawn_at = COALESCE(withdrawn_at, now())
    WHERE tenant_id = NEW.tenant_id
      AND employee_id = NEW.id
      AND consent_granted = true
      AND withdrawn_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS employee_exit_purges_face_templates ON public.employees;
CREATE TRIGGER employee_exit_purges_face_templates
AFTER UPDATE OF exited_at ON public.employees
FOR EACH ROW EXECUTE FUNCTION public.purge_embeddings_on_employee_exit();

REVOKE EXECUTE ON FUNCTION public.purge_embeddings_on_employee_exit() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.purge_embeddings_on_employee_exit() FROM anon, authenticated;

-- Automatically enable RLS for future tables created in public.
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table', 'partitioned table')
  LOOP
    IF cmd.schema_name IS NOT NULL
       AND cmd.schema_name IN ('public')
       AND cmd.schema_name NOT IN ('pg_catalog', 'information_schema')
       AND cmd.schema_name NOT LIKE 'pg_toast%'
       AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl
        FROM pg_catalog.pg_class c
        WHERE c.oid = cmd.objid;
        EXECUTE format(
          'ALTER TABLE IF EXISTS %I.%I ENABLE ROW LEVEL SECURITY',
          cmd.schema_name,
          tbl
        );
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
    ELSE
      RAISE LOG 'rls_auto_enable: skip % (schema: %)',
        cmd.object_identity, cmd.schema_name;
    END IF;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated;

DROP EVENT TRIGGER IF EXISTS ensure_rls;
CREATE EVENT TRIGGER ensure_rls
  ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  EXECUTE FUNCTION public.rls_auto_enable();

-- Future public tables created by postgres must not be exposed to API roles.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
-- Preserve the live project's function and service-role grants.
GRANT EXECUTE ON FUNCTION public.app_current_tenant_id() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_active_biometric_consent() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_embeddings_on_consent_withdrawal() TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON ALL TABLES IN SCHEMA public TO service_role;


-- Self-service human-user membership and onboarding. Keep aligned with the production migration.
-- Self-service organisation onboarding for Google-authenticated human users.
-- The owner assignment is server-side and derived only from auth.uid().
create schema if not exists private;
alter table public.sites add column if not exists address text;
alter table public.sites add column if not exists operational_details text;
drop function if exists public.setup_initial_account(text,text,text,text,text,text,text,text);
drop function if exists private.setup_initial_account(text,text,text,text,text,text,text,text);
revoke all on schema private from public, anon, authenticated;

create table if not exists public.tenant_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','operator','viewer')),
  status text not null default 'active' check (status in ('active','invited','suspended')),
  created_at timestamptz not null default now(),
  unique (tenant_id, user_id)
);
create index if not exists tenant_members_user_status_idx
  on public.tenant_members(user_id, status);
create unique index if not exists tenant_members_one_active_owner_per_user
  on public.tenant_members(user_id) where role = 'owner' and status = 'active';
alter table public.tenant_members enable row level security;
revoke all on public.tenant_members from anon, authenticated;
grant select on public.tenant_members to authenticated;
drop policy if exists tenant_members_read_self on public.tenant_members;
create policy tenant_members_read_self on public.tenant_members
  for select to authenticated using (user_id = (select auth.uid()));

create table if not exists public.tenant_profiles (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  business_type text not null,
  country text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.tenant_profiles enable row level security;
grant select on public.tenants to authenticated;
drop policy if exists tenants_member_read on public.tenants;
create policy tenants_member_read on public.tenants
  for select to authenticated using (
    exists (
      select 1 from public.tenant_members m
      where m.tenant_id = tenants.id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );
revoke all on public.tenant_profiles from anon, authenticated;
grant select on public.tenant_profiles to authenticated;
drop policy if exists tenant_profiles_member_read on public.tenant_profiles;
create policy tenant_profiles_member_read on public.tenant_profiles
  for select to authenticated using (
    exists (
      select 1 from public.tenant_members m
      where m.tenant_id = tenant_profiles.tenant_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create or replace function private.setup_initial_account(
  p_business_name text,
  p_business_type text,
  p_country text,
  p_contact_name text,
  p_contact_email text,
  p_contact_phone text,
  p_site_name text,
  p_site_address text,
  p_operational_details text,
  p_timezone text
) returns table(tenant_id uuid, site_id uuid, created boolean)
language plpgsql security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user uuid := auth.uid();
  v_tenant uuid;
  v_site uuid;
  v_slug text;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  perform 1 from auth.users where id = v_user for update;
  if length(trim(coalesce(p_business_name,''))) not between 2 and 120
     or length(trim(coalesce(p_site_name,''))) not between 2 and 120
     or length(trim(coalesce(p_business_type,''))) not between 2 and 80
     or length(trim(coalesce(p_country,''))) not between 2 and 80
     or length(trim(coalesce(p_site_address,''))) not between 3 and 250
     or length(coalesce(p_operational_details,'')) > 2000 then
    raise exception 'Please provide valid organisation and premises details' using errcode = '22023';
  end if;

  select m.tenant_id into v_tenant
  from public.tenant_members m
  where m.user_id = v_user and m.status = 'active' and m.role = 'owner'
  order by m.created_at limit 1;
  if v_tenant is not null then
    select s.id into v_site from public.sites s
      where s.tenant_id = v_tenant order by s.created_at limit 1;
    return query select v_tenant, v_site, false;
    return;
  end if;

  v_slug := trim(both '-' from regexp_replace(lower(trim(p_business_name)), '[^a-z0-9]+', '-', 'g'));
  if v_slug = '' then v_slug := 'organisation'; end if;
  v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text,'-',''),1,8);

  insert into public.tenants(name, slug, timezone)
    values (trim(p_business_name), v_slug, coalesce(nullif(trim(p_timezone),''),'Africa/Nairobi'))
    returning id into v_tenant;
  insert into public.sites(tenant_id, name, address, operational_details, timezone)
    values (v_tenant, trim(p_site_name), trim(p_site_address), nullif(trim(p_operational_details),''), coalesce(nullif(trim(p_timezone),''),'Africa/Nairobi'))
    returning id into v_site;
  insert into public.tenant_members(tenant_id,user_id,role,status)
    values (v_tenant,v_user,'owner','active');
  insert into public.tenant_profiles(tenant_id,business_type,country,contact_name,contact_email,contact_phone)
    values (v_tenant,trim(p_business_type),trim(p_country),nullif(trim(p_contact_name),''),nullif(trim(p_contact_email),''),nullif(trim(p_contact_phone),''));
  return query select v_tenant, v_site, true;
end;
$$;
revoke all on function private.setup_initial_account(text,text,text,text,text,text,text,text,text,text) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.setup_initial_account(text,text,text,text,text,text,text,text,text,text) to authenticated;

create or replace function public.setup_initial_account(
  p_business_name text,
  p_business_type text,
  p_country text,
  p_contact_name text,
  p_contact_email text,
  p_contact_phone text,
  p_site_name text,
  p_site_address text,
  p_operational_details text,
  p_timezone text
) returns table(tenant_id uuid, site_id uuid, created boolean)
language sql security invoker
set search_path = pg_catalog, public
as $$
  select * from private.setup_initial_account(
    p_business_name,p_business_type,p_country,p_contact_name,p_contact_email,
    p_contact_phone,p_site_name,p_site_address,p_operational_details,p_timezone
  );
$$;
revoke all on function public.setup_initial_account(text,text,text,text,text,text,text,text,text,text) from public, anon;
grant execute on function public.setup_initial_account(text,text,text,text,text,text,text,text,text,text) to authenticated;

notify pgrst, 'reload schema';
