# Live Supabase migration history

This repository is connected to Supabase project `eoxwfqzildmtqfnkchwl`. The live database has the schema currently represented by `../db/schema.sql`.

The production migrations already applied are:

- `20261214135626_smartpremises_cctv_attendance_core.sql`
- `20261214135651_smartpremises_tenant_indexes_and_function_hardening.sql`
- `20261214140332_restrict_rls_auto_enable_function_execute.sql`
- `20261214141349_attendance_evidence_and_camera_escalation_cooldowns.sql`
- `20261214142440_fix_camera_voice_cooldowns_incident_fk.sql`
- `20261214142536_restrict_public_data_api_access.sql`
- `20261214142908_index_camera_voice_cooldown_incident_fk.sql`
- `20261214143701_secure_future_public_schema_default_privileges.sql`
- `20261214150816_purge_employee_face_templates_on_exit.sql`

The database schema and row-level security were applied and checked against the live project. The migration records above are maintained by Supabase. Do not replay an initial schema migration against the already-migrated production database. For a new environment, create a separate development project or branch and apply the versioned SQL migration history there after review.
