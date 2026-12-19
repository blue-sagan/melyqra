# Live Supabase migration history

Supabase project: `eoxwfqzildmtqfnkchwl` (PostgreSQL 17, pgvector 0.8.2).

The production database reports these applied migrations:

- `20261214135626_smartpremises_cctv_attendance_core.sql`
- `20261214135651_smartpremises_tenant_indexes_and_function_hardening.sql`
- `20261214140332_restrict_rls_auto_enable_function_execute.sql`
- `20261214141349_attendance_evidence_and_camera_escalation_cooldowns.sql`
- `20261214142440_fix_camera_voice_cooldowns_incident_fk.sql`
- `20261214142536_restrict_public_data_api_access.sql`
- `20261214142908_index_camera_voice_cooldown_incident_fk.sql`
- `20261214143701_secure_future_public_schema_default_privileges.sql`
- `20261214150816_purge_employee_face_templates_on_exit.sql`

## Files included in this repository

- `20261214150816_purge_employee_face_templates_on_exit.sql` is the incremental privacy migration included here.
- `20261214160000_smartpremises_full_schema_snapshot.sql` is an idempotent full schema snapshot for a new development project. It includes the 21 public tables, tenant RLS policies, biometric cleanup triggers, future-table RLS enforcement, and secure default privileges.
- `db/schema.sql` is the matching rolled-up schema reference.

The SQL source files for the earlier eight production migrations are not present in this repository; their applied versions are recorded in the live Supabase migration history above. Do not assume this repository contains the original incremental migration sequence.

The live production database was verified independently. It has 24 public tables, RLS enabled on all 24, 20 forced tenant-isolation policies, 22 tenant-isolation policies, no direct `anon` or `authenticated` table grants on protected data tables, and the employee-exit/consent-withdrawal embedding cleanup triggers.

Do not replay production migration history against the already-migrated production database. For a new environment, use a separate Supabase dev project or branch and apply the full snapshot after reviewing it. Never use the full snapshot as an additional production migration.
