-- Handovers become live customer collaborations. The old draft/sealed/
-- delivered/accepted lifecycle is migrated to active/archived; nothing is
-- locked after an export anymore.
ALTER TABLE handovers ADD COLUMN share_token TEXT;
ALTER TABLE handovers ADD COLUMN share_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE handovers ADD COLUMN share_passphrase_salt TEXT NOT NULL DEFAULT '';
ALTER TABLE handovers ADD COLUMN share_passphrase_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE handovers ADD COLUMN share_expires_at TEXT;
ALTER TABLE handovers ADD COLUMN share_created_at TEXT;
ALTER TABLE handovers ADD COLUMN share_last_viewed_at TEXT;
ALTER TABLE handovers ADD COLUMN share_view_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE handovers ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX handovers_share_token_unique ON handovers(share_token);

CREATE TABLE handover_projects (
  handover_id INTEGER NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (handover_id, project_id)
);

CREATE TABLE handover_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handover_id INTEGER NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  at TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX handover_updates_handover_idx ON handover_updates(handover_id, at);

-- A document item can belong to one project; NULL is an overall collaboration
-- document. The same document can be linked twice, once overall and once per
-- project, because the item row is the placement.
ALTER TABLE handover_items ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;

UPDATE handovers SET status = CASE
  WHEN status IN ('draft', 'sealed', 'delivered', 'accepted') THEN 'active'
  WHEN status = 'revoked' THEN 'archived'
  ELSE 'active'
END;

INSERT OR IGNORE INTO handover_projects (handover_id, project_id, sort_order)
SELECT handover_id, ref_id, 0 FROM handover_items WHERE kind = 'project' AND ref_id IS NOT NULL;

INSERT OR IGNORE INTO handover_projects (handover_id, project_id, sort_order)
SELECT id, project_id, 0 FROM handovers WHERE project_id IS NOT NULL;

-- Task items know their project through the task row.
UPDATE handover_items
SET project_id = (SELECT project_id FROM tasks WHERE tasks.id = handover_items.ref_id)
WHERE kind = 'task' AND project_id IS NULL;

-- A handover that had exactly one project keeps its documents in that project.
UPDATE handover_items
SET project_id = (
  SELECT hp.project_id FROM handover_projects hp WHERE hp.handover_id = handover_items.handover_id LIMIT 1
)
WHERE kind = 'document'
  AND project_id IS NULL
  AND (SELECT COUNT(*) FROM handover_projects hp WHERE hp.handover_id = handover_items.handover_id) = 1;
