import { describe, expect, it } from "vitest";
import {
  HANDOVER_PACKAGE_FORMAT,
  HANDOVER_PACKAGE_VERSION,
  canTransitionHandover,
  envelopeFromHtml,
  handoverCounts,
  handoverDossierName,
  handoverFileName,
  handoverTotalItems,
  isHandoverEditable,
  isHandoverEnvelope,
  nextHandoverStatuses,
  passphraseProblem,
  type HandoverEnvelope,
} from "@/domain/handover";
import { credentialHint, credentialProblem, credentialUrlProblem } from "@/domain/vault";

describe("handover passphrase", () => {
  it("requires length, three character classes, and substance", () => {
    expect(passphraseProblem("short")).toContain("12");
    expect(passphraseProblem("aaaaaaaaaaaaaaaaaa")).toContain("character");
    expect(passphraseProblem("alllowercaseonly123")).toContain("three");
    expect(passphraseProblem("Correct-Horse-9-Battery")).toBeNull();
    expect(passphraseProblem("Ein sehr langes Passwort 7")).toBeNull();
    expect(passphraseProblem("Abcdefgh1234")).toBeNull();
    expect(passphraseProblem("Abcdefgh123")).toContain("12");
    expect(passphraseProblem("            ")).toContain("blank");
    expect(passphraseProblem("ÄÖÜäöüÄÖÜ1234")).toBeNull();
    expect(passphraseProblem("!!!???+++---")).toContain("three");
  });
});

describe("collaboration status", () => {
  it("moves an active collaboration through paused and completed", () => {
    expect(canTransitionHandover("active", "paused")).toBe(true);
    expect(canTransitionHandover("paused", "active")).toBe(true);
    expect(canTransitionHandover("active", "completed")).toBe(true);
    expect(canTransitionHandover("completed", "active")).toBe(true);
    expect(canTransitionHandover("completed", "archived")).toBe(true);
    expect(canTransitionHandover("archived", "active")).toBe(true);
    expect(canTransitionHandover("archived", "completed")).toBe(false);
    expect(nextHandoverStatuses("active")).toEqual(["paused", "completed", "archived"]);
    expect(nextHandoverStatuses("paused")).toEqual(["active", "completed", "archived"]);
    expect(nextHandoverStatuses("completed")).toEqual(["active", "archived"]);
    expect(nextHandoverStatuses("archived")).toEqual(["active"]);
  });

  it("keeps every status editable except archived", () => {
    expect(isHandoverEditable("active")).toBe(true);
    expect(isHandoverEditable("paused")).toBe(true);
    expect(isHandoverEditable("completed")).toBe(true);
    expect(isHandoverEditable("archived")).toBe(false);
  });
});

describe("handover naming and counts", () => {
  it("creates safe file names and strips umlauts", () => {
    expect(handoverFileName("Übergabe Website Relaunch!", 7)).toBe("handover-ubergabe-website-relaunch-7.managr-handover");
    expect(handoverDossierName("Übergabe Website Relaunch!", 7)).toBe("handover-ubergabe-website-relaunch-7.html");
    expect(handoverFileName("***", 3)).toBe("handover-package-3.managr-handover");
    expect(handoverFileName("../etc/passwd", 1)).toBe("handover-etc-passwd-1.managr-handover");
    expect(handoverFileName("x".repeat(200), 2).length).toBeLessThanOrEqual("handover-".length + 60 + "-2.managr-handover".length);
    expect(handoverFileName("Grüße & Straße", 4)).toBe("handover-grusse-strasse-4.managr-handover");
  });

  it("counts the manifest by item kind", () => {
    const counts = handoverCounts([
      { kind: "task", deliverable: true },
      { kind: "task", deliverable: false },
      { kind: "invoice" },
      { kind: "document" },
      { kind: "credential" },
      { kind: "note" },
      { kind: "project" },
    ]);
    expect(counts).toEqual({ tasks: 2, deliverables: 1, invoices: 1, documents: 1, credentials: 1, notes: 1 });
    expect(handoverTotalItems(counts)).toBe(6);
    expect(handoverTotalItems({ tasks: 0, deliverables: 0, invoices: 0, documents: 0, credentials: 0, notes: 0 })).toBe(0);
  });
});

describe("handover envelope", () => {
  const envelope: HandoverEnvelope = {
    format: HANDOVER_PACKAGE_FORMAT,
    version: HANDOVER_PACKAGE_VERSION,
    kdf: "PBKDF2-SHA256",
    iterations: 600_000,
    salt: "c2FsdA==",
    iv: "aXY=",
    data: "ZGF0YQ==",
  };

  it("accepts only the supported envelope shape", () => {
    expect(isHandoverEnvelope(envelope)).toBe(true);
    expect(isHandoverEnvelope({ ...envelope, version: 99 })).toBe(false);
    expect(isHandoverEnvelope({ ...envelope, data: 42 })).toBe(false);
    expect(isHandoverEnvelope({ ...envelope, kdf: "scrypt" })).toBe(false);
    expect(isHandoverEnvelope({ ...envelope, iterations: "600000" })).toBe(false);
    expect(isHandoverEnvelope(null)).toBe(false);
    expect(isHandoverEnvelope([])).toBe(false);
  });

  it("finds the embedded envelope in the dossier without executing it", () => {
    const html = `<html><body><script type="application/json" id="managr-package">${JSON.stringify(envelope)}</script></body></html>`;
    expect(envelopeFromHtml(html)).toEqual(envelope);
    expect(envelopeFromHtml("<html></html>")).toBeNull();
    expect(envelopeFromHtml(`<script type="application/json" id="managr-package">{bad</script>`)).toBeNull();
    expect(envelopeFromHtml(`<script id="managr-package" type="application/json">${JSON.stringify(envelope)}</script>`)).toBeNull();
  });
});

describe("vault", () => {
  it("masks a secret down to its last four characters", () => {
    expect(credentialHint("super-secret-password")).toBe("••••word");
    expect(credentialHint("abc")).toBe("••••");
    expect(credentialHint("")).toBe("");
  });

  it("validates the label, secret, and URL", () => {
    expect(credentialProblem("", "secret")).toContain("label");
    expect(credentialProblem("GitHub", "")).toContain("secret");
    expect(credentialProblem("GitHub", "token")).toBeNull();
    expect(credentialProblem("   ", "token")).toContain("label");
    expect(credentialProblem("x".repeat(121), "token")).toContain("long");
    expect(credentialProblem("GitHub", "   ")).toContain("secret");
    expect(credentialProblem("GitHub", "x".repeat(10_001))).toContain("long");
    expect(credentialUrlProblem("")).toBeNull();
    expect(credentialUrlProblem("https://example.com/login")).toBeNull();
    expect(credentialUrlProblem("HTTP://EXAMPLE.COM")).toBeNull();
    expect(credentialUrlProblem("example.com")).toContain("http");
    expect(credentialUrlProblem("ftp://example.com")).toContain("http");
    expect(credentialUrlProblem("https://")).toContain("valid");
    expect(credentialUrlProblem("  https://example.com  ")).toBeNull();
  });
});
