-- A handover can be grouped by customer even when no project is known. A
-- handover created automatically from an issued invoice records that origin.
ALTER TABLE handovers ADD COLUMN customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE handovers ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual';

-- The generated invoice PDF is a document in its own right. One document per
-- invoice; SQLite allows many NULL values in a unique index.
ALTER TABLE documents ADD COLUMN source_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX documents_source_invoice_unique ON documents(source_invoice_id);
CREATE INDEX handovers_company_customer_idx ON handovers(company_id, customer_id, status);
