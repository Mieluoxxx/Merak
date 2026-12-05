-- Performance indexes eliminating full-table scans on node reads, media ref sync, and revision lookup.

CREATE INDEX IF NOT EXISTS nodes_parent_active_idx
  ON nodes(parent_id) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS media_refs_node_idx
  ON media_refs(node_id);

CREATE INDEX IF NOT EXISTS node_revisions_sha_idx
  ON node_revisions(content_sha256);
