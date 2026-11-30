-- A FinTS/HBCI connection (Kreissparkasse, Sparkasse, Volksbank …) stores the
-- bank code, the bank's FinTS endpoint, the product registration, and the banking
-- information the bank returned, so later syncs skip the initial synchronization.
-- `login` holds the FinTS user ID (Benutzerkennung) and `secret_key` the PIN.
ALTER TABLE bank_connections ADD COLUMN bank_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN bank_url TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN customer_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN product_id TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN product_version TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN tan_method_id INTEGER;
ALTER TABLE bank_connections ADD COLUMN tan_media_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bank_connections ADD COLUMN banking_info TEXT NOT NULL DEFAULT '';
