-- Migration 0004: Zstd Prefix Delta revision storage, GC touch tracking, and pinned milestones
-- Idempotent for both fresh and existing PostgreSQL / Supabase installations.

ALTER TABLE revision_blobs
  ADD COLUMN IF NOT EXISTS delta_base_sha256 TEXT REFERENCES revision_blobs(sha256),
  ADD COLUMN IF NOT EXISTS delta_depth INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS chain_stored_bytes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_touched_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

UPDATE revision_blobs
  SET chain_stored_bytes = stored_bytes
  WHERE chain_stored_bytes = 0 AND stored_bytes > 0;

UPDATE revision_blobs
  SET last_touched_at = created_at
  WHERE last_touched_at IS NULL OR last_touched_at = '';

DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'revision_blobs'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%encoding%'
      AND c.conname NOT IN ('revision_blobs_encoding_check', 'revision_blobs_delta_invariant_check')
  LOOP
    EXECUTE format('ALTER TABLE revision_blobs DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'revision_blobs_encoding_check'
  ) THEN
    ALTER TABLE revision_blobs
      ADD CONSTRAINT revision_blobs_encoding_check
      CHECK (encoding IN ('utf8', 'gzip', 'zstd', 'zstd_delta'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'revision_blobs_delta_invariant_check'
  ) THEN
    ALTER TABLE revision_blobs
      ADD CONSTRAINT revision_blobs_delta_invariant_check
      CHECK (
        (encoding = 'zstd_delta' AND delta_base_sha256 IS NOT NULL AND delta_base_sha256 <> sha256 AND delta_depth > 0)
        OR
        (encoding <> 'zstd_delta' AND delta_base_sha256 IS NULL AND delta_depth = 0)
      );
  END IF;
END $$;

ALTER TABLE revision_blobs ALTER COLUMN data SET STORAGE EXTERNAL;

CREATE INDEX IF NOT EXISTS revision_blobs_base_idx
  ON revision_blobs(delta_base_sha256)
  WHERE delta_base_sha256 IS NOT NULL;

ALTER TABLE node_revisions
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pin_label TEXT;
