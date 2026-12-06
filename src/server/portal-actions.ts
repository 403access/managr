"use server";

import { redirect } from "next/navigation";
import { loadHandoverByToken } from "./queries";
import { clearPortalCookie, setPortalCookie, shareExpired, verifyPassphrase } from "./share";

export async function unlockPortal(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const passphrase = String(formData.get("passphrase") ?? "");
  const handover = loadHandoverByToken(token);
  if (!handover || shareExpired(handover)) {
    redirect(`/portal/${token}`);
    return;
  }
  if (!verifyPassphrase(passphrase, handover.sharePassphraseSalt, handover.sharePassphraseHash)) {
    redirect(`/portal/${token}?error=1`);
    return;
  }
  await setPortalCookie(handover, token);
  redirect(`/portal/${token}`);
}

export async function lockPortal(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  await clearPortalCookie(token);
  redirect(`/portal/${token}`);
}
