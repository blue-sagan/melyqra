-- Cloudflare R2 evidence object references.
-- Evidence is first written under pending-archive/ so the bucket's seven-day
-- incidents/ lifecycle rule cannot delete it before a TeraBox archive is verified.
ALTER TABLE public.incident_evidence
  ADD COLUMN IF NOT EXISTS snapshot_key text,
  ADD COLUMN IF NOT EXISTS snapshot_sha256 text,
  ADD COLUMN IF NOT EXISTS snapshot_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS clip_key text,
  ADD COLUMN IF NOT EXISTS clip_sha256 text,
  ADD COLUMN IF NOT EXISTS clip_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS archive_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS archive_attempts integer NOT NULL DEFAULT 0 CHECK (archive_attempts >= 0),
  ADD COLUMN IF NOT EXISTS archive_next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS archive_lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS archive_lease_token uuid,
  ADD COLUMN IF NOT EXISTS archive_last_error text,
  ADD COLUMN IF NOT EXISTS archive_verified_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'incident_evidence_archive_status_check'
      AND conrelid = 'public.incident_evidence'::regclass
  ) THEN
    ALTER TABLE public.incident_evidence
      ADD CONSTRAINT incident_evidence_archive_status_check
      CHECK (archive_status IN ('pending', 'verified', 'failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS incident_evidence_archive_pending_idx
  ON public.incident_evidence (created_at)
  WHERE archive_status = 'pending';
