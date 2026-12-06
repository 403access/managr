import "server-only";
import { loadHandoverByToken } from "./queries";
import { portalAuthorized, shareExpired } from "./share";

export type PortalAccess =
  | { kind: "missing" }
  | { kind: "locked"; token: string }
  | { kind: "ok"; token: string; handover: NonNullable<ReturnType<typeof loadHandoverByToken>> };

export async function portalAccess(token: string): Promise<PortalAccess> {
  const handover = loadHandoverByToken(token);
  if (!handover || shareExpired(handover)) return { kind: "missing" };
  if (!(await portalAuthorized(handover, token))) return { kind: "locked", token };
  return { kind: "ok", token, handover };
}
