/**
 * The desk is mounted under `/app` next to the docs site at `/docs`.
 * `next/link` and the Next.js router add this prefix automatically; use
 * `withBasePath` for raw URLs such as downloads, API fetches, and redirects
 * created with `NextResponse`.
 */
export const BASE_PATH = "/app";

export function withBasePath(path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  if (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`) || path.startsWith(`${BASE_PATH}?`) || path.startsWith(`${BASE_PATH}#`)) {
    return path;
  }
  return `${BASE_PATH}${path}`;
}
