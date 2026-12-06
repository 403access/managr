/** A credential is a named secret that belongs to a company and optionally a project. */
export function credentialHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.length <= 4) return "••••";
  return `••••${trimmed.slice(-4)}`;
}

export function credentialProblem(label: string, secret: string): string | null {
  if (!label.trim()) return "The credential needs a label.";
  if (label.trim().length > 120) return "The label is too long.";
  if (!secret.trim()) return "The credential needs a secret.";
  if (secret.length > 10_000) return "The secret is too long.";
  return null;
}

/** A URL is optional, but a typed one has to be a web address. */
export function credentialUrlProblem(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return "The URL must start with http:// or https://.";
  try {
    new URL(trimmed);
    return null;
  } catch {
    return "The URL is not valid.";
  }
}
