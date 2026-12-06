-- A handover is a project and the artifacts around it. `status` moves
-- draft -> sealed -> delivered -> accepted, with revoked as the terminal exit.
-- The passphrase is never stored; only the sealed package, its hash, and the
-- manifest summary are kept. A sealed package is immutable evidence.
CREATE TABLE handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  recipient TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  expires_on TEXT,
  package_file_name TEXT NOT NULL DEFAULT '',
  package_html_name TEXT NOT NULL DEFAULT '',
  package_sha256 TEXT NOT NULL DEFAULT '',
  package_size_bytes INTEGER NOT NULL DEFAULT 0,
  manifest_json TEXT NOT NULL DEFAULT '{}',
  source_ref TEXT NOT NULL DEFAULT '',
  source_company TEXT NOT NULL DEFAULT '',
  sealed_at TEXT,
  delivered_at TEXT,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX handovers_company_idx ON handovers(company_id, status);

-- The scope of a draft. `ref_id` points at the live row; the sealed package
-- carries a snapshot, so later edits and deletions cannot rewrite a handover.
CREATE TABLE handover_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handover_id INTEGER NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref_id INTEGER,
  label TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  checksum TEXT NOT NULL DEFAULT '',
  included INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX handover_items_handover_idx ON handover_items(handover_id, kind);

-- Append-only, like tax_filing_events. A handover's history is its evidence.
CREATE TABLE handover_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handover_id INTEGER NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'desk',
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  payload_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX handover_events_handover_idx ON handover_events(handover_id, at);

-- Secrets are AES-256-GCM encrypted with a key file beside the database, so a
-- copy of managr.db alone does not reveal them. The hint is the last four
-- characters; the plaintext secret is never returned in a list view.
CREATE TABLE vault_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  secret_ciphertext TEXT NOT NULL,
  secret_hint TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX vault_entries_company_project_idx ON vault_entries(company_id, project_id);
