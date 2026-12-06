import "server-only";
import fs from "fs";
import path from "path";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { shareKeyPath } from "@/db/paths";

const COOKIE_DAYS = 7;
const SCRYPT_KEY_BYTES = 32;

let cachedKey: Buffer | null = null;

function shareKey(): Buffer {
  if (cachedKey) return cachedKey;
  const file = shareKeyPath();
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8").trim();
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new Error("The portal key is damaged. Restore data/.share-key from a backup.");
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // A filesystem without POSIX permissions keeps its own default.
    }
    cachedKey = key;
    return key;
  }
  const key = randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.toString("base64"), { mode: 0o600 });
  cachedKey = key;
  return key;
}

export function createShareToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashPassphrase(passphrase: string): { salt: string; hash: string } {
  const salt = randomBytes(16);
  const hash = scryptSync(passphrase.normalize("NFKC"), salt, SCRYPT_KEY_BYTES);
  return { salt: salt.toString("base64"), hash: hash.toString("base64") };
}

export function verifyPassphrase(passphrase: string, salt: string, expected: string): boolean {
  try {
    const saltBytes = Buffer.from(salt, "base64");
    const expectedBytes = Buffer.from(expected, "base64");
    if (saltBytes.length === 0 || expectedBytes.length !== SCRYPT_KEY_BYTES) return false;
    const actual = scryptSync(passphrase.normalize("NFKC"), saltBytes, SCRYPT_KEY_BYTES);
    return timingSafeEqual(actual, expectedBytes);
  } catch {
    return false;
  }
}

export function portalCookieName(token: string): string {
  return `managr-portal-${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
}

function signature(token: string, expires: number, passphraseHash: string): string {
  return createHmac("sha256", shareKey()).update(`${token}:${expires}:${passphraseHash}`).digest("base64url");
}

export type ShareLike = {
  sharePassphraseHash: string;
  sharePassphraseSalt: string;
  shareExpiresAt: string | null;
};

export function shareExpired(handover: ShareLike): boolean {
  return Boolean(handover.shareExpiresAt && handover.shareExpiresAt < new Date().toISOString().slice(0, 10));
}

/** True when the link needs no passphrase, or the signed portal cookie matches. */
export async function portalAuthorized(handover: ShareLike, token: string): Promise<boolean> {
  if (!handover.sharePassphraseHash) return true;
  const jar = await cookies();
  const raw = jar.get(portalCookieName(token))?.value;
  if (!raw) return false;
  const [expiresRaw, provided] = raw.split(".");
  const expires = Number(expiresRaw);
  if (!Number.isSafeInteger(expires) || expires < Date.now() || !provided) return false;
  const expected = signature(token, expires, handover.sharePassphraseHash);
  try {
    return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  } catch {
    return false;
  }
}

export async function setPortalCookie(handover: ShareLike, token: string): Promise<void> {
  const expires = Date.now() + COOKIE_DAYS * 24 * 60 * 60 * 1000;
  const jar = await cookies();
  jar.set(portalCookieName(token), `${expires}.${signature(token, expires, handover.sharePassphraseHash)}`, {
    httpOnly: true,
    sameSite: "lax",
    path: `/portal/${token}`,
    maxAge: COOKIE_DAYS * 24 * 60 * 60,
  });
}

export async function clearPortalCookie(token: string): Promise<void> {
  const jar = await cookies();
  jar.delete(portalCookieName(token));
}
