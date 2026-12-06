import path from "path";

export function databasePath(): string {
  return path.join(process.cwd(), "data", "managr.db");
}

export function uploadsDir(): string {
  return path.join(process.cwd(), "data", "uploads");
}

/** The key that encrypts vault secrets at rest. It sits beside the database. */
export function vaultKeyPath(): string {
  return path.join(process.cwd(), "data", ".vault-key");
}

/** The key that signs customer-portal cookies. */
export function shareKeyPath(): string {
  return path.join(process.cwd(), "data", ".share-key");
}

/** Sealed handover packages, written only after a passphrase encrypts them. */
export function handoversDir(): string {
  return path.join(process.cwd(), "data", "handovers");
}
