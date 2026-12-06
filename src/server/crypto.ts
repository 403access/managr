import "server-only";
import fs from "fs";
import path from "path";
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import {
  HANDOVER_PACKAGE_FORMAT,
  HANDOVER_PACKAGE_VERSION,
  HANDOVER_PBKDF2_ITERATIONS,
  envelopeFromHtml,
  isHandoverEnvelope,
  type HandoverEnvelope,
} from "@/domain/handover";
import { vaultKeyPath } from "@/db/paths";

const IV_BYTES = 12;
const SALT_BYTES = 16;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 2_000_000;

let cachedKey: Buffer | null = null;

/**
 * The local vault key protects secrets at rest. It is a separate file with
 * owner-only permissions: copying managr.db alone does not reveal a secret.
 * This is not a substitute for disk encryption on a compromised machine.
 */
function localVaultKey(): Buffer {
  if (cachedKey) return cachedKey;
  const file = vaultKeyPath();
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8").trim();
    const key = Buffer.from(raw, "base64");
    if (key.length !== KEY_BYTES) throw new Error("The vault key is damaged. Restore data/.vault-key from a backup.");
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // A filesystem without POSIX permissions keeps its own default.
    }
    cachedKey = key;
    return key;
  }
  const key = randomBytes(KEY_BYTES);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.toString("base64"), { mode: 0o600 });
  cachedKey = key;
  return key;
}

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** `v1:<iv>:<tag>:<ciphertext>`, all base64. AES-256-GCM authenticates the value. */
export function encryptLocal(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", localVaultKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptLocal(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("The stored secret is damaged.");
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const ciphertext = Buffer.from(parts[3], "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("The stored secret is damaged.");
  const decipher = createDecipheriv("aes-256-gcm", localVaultKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function passphraseKey(passphrase: string, salt: Buffer, iterations: number): Buffer {
  return pbkdf2Sync(passphrase.normalize("NFKC"), salt, iterations, KEY_BYTES, "sha256");
}

/** Encrypts the JSON payload with a key derived from the one-time handover passphrase. */
export function sealEnvelope(payload: string, passphrase: string): HandoverEnvelope {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const iterations = HANDOVER_PBKDF2_ITERATIONS;
  const cipher = createCipheriv("aes-256-gcm", passphraseKey(passphrase, salt, iterations), iv);
  const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: HANDOVER_PACKAGE_FORMAT,
    version: HANDOVER_PACKAGE_VERSION,
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    data: Buffer.concat([ciphertext, tag]).toString("base64"),
  };
}

/** Throws a plain sentence when the passphrase is wrong or the envelope was changed. */
export function openEnvelope(envelope: HandoverEnvelope, passphrase: string): string {
  if (!isHandoverEnvelope(envelope)) throw new Error("This is not a managr handover package.");
  if (envelope.iterations < MIN_ITERATIONS || envelope.iterations > MAX_ITERATIONS) {
    throw new Error("The package uses an unsupported key derivation.");
  }
  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const data = Buffer.from(envelope.data, "base64");
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || data.length <= TAG_BYTES) {
    throw new Error("The handover package is damaged.");
  }
  const ciphertext = data.subarray(0, data.length - TAG_BYTES);
  const tag = data.subarray(data.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv("aes-256-gcm", passphraseKey(passphrase, salt, envelope.iterations), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("The passphrase does not open this handover package, or the file was changed.");
  }
}

/** Accepts either the `.managr-handover` JSON file or the self-decrypting dossier. */
export function envelopeFromFile(text: string): HandoverEnvelope {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("The handover package is not valid JSON.");
    }
    if (!isHandoverEnvelope(parsed)) throw new Error("This is not a managr handover package.");
    return parsed;
  }
  const embedded = envelopeFromHtml(text);
  if (!isHandoverEnvelope(embedded)) throw new Error("This dossier does not carry a managr handover package.");
  return embedded;
}
