-- Forward migration for Yjs CRDT collaboration persistence and generation fencing.

ALTER TABLE nodes
  ADD COLUMN IF NOT EXISTS collab_generation INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS collab_projected_seq INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS node_yjs_snapshots (
  node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
  collab_generation INTEGER NOT NULL DEFAULT 1,
  last_update_id INTEGER NOT NULL DEFAULT 0,
  state BYTEA NOT NULL,
  state_vector BYTEA NOT NULL,
  base_version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE TABLE IF NOT EXISTS node_yjs_updates (
  id SERIAL PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  collab_generation INTEGER NOT NULL DEFAULT 1,
  update_data BYTEA NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE INDEX IF NOT EXISTS node_yjs_updates_node_gen_idx
  ON node_yjs_updates(node_id, collab_generation, id);

-- Lock down direct Supabase PostgREST Data API access on newly added collaboration tables.
ALTER TABLE node_yjs_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE node_yjs_updates ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE node_yjs_snapshots, node_yjs_updates FROM anon, authenticated;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;
