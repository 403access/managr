import { describe, expect, it } from "vitest";
import { envelopeFromFile, openEnvelope, sealEnvelope } from "@/server/crypto";
import { renderHandoverDossier } from "@/server/handover";

const passphrase = "Correct-Horse-9-Battery";

describe("handover package encryption", () => {
  it("seals and opens a payload round trip", () => {
    const payload = JSON.stringify({ hello: "world", secret: "do-not-leak" });
    const envelope = sealEnvelope(payload, passphrase);
    expect(JSON.stringify(envelope)).not.toContain("do-not-leak");
    expect(openEnvelope(envelope, passphrase)).toBe(payload);
  });

  it("rejects a wrong passphrase and a changed envelope", () => {
    const envelope = sealEnvelope(JSON.stringify({ hello: "world" }), passphrase);
    expect(() => openEnvelope(envelope, "Wrong-Passphrase-9")).toThrow(/passphrase/i);
    expect(() => openEnvelope({ ...envelope, data: `${envelope.data.slice(0, -4)}AAAA` }, passphrase)).toThrow();
    expect(() => openEnvelope({ ...envelope, salt: "" }, passphrase)).toThrow();
    expect(() => openEnvelope({ ...envelope, iv: "" }, passphrase)).toThrow();
    expect(() => openEnvelope({ ...envelope, data: "" }, passphrase)).toThrow();
    expect(() => openEnvelope({ ...envelope, kdf: "scrypt" as never }, passphrase)).toThrow(/not a managr/i);
    expect(() => openEnvelope({ ...envelope, iterations: 1 }, passphrase)).toThrow(/key derivation/i);
    expect(() => openEnvelope({ ...envelope, iterations: 9_000_000 }, passphrase)).toThrow(/key derivation/i);
  });

  it("normalizes unicode passphrases on both sides", () => {
    const composed = "Café-Passphrase-9";
    const decomposed = composed.normalize("NFD");
    const envelope = sealEnvelope(JSON.stringify({ hello: "unicode" }), composed);
    expect(openEnvelope(envelope, decomposed)).toBe(JSON.stringify({ hello: "unicode" }));
  });

  it("round-trips a one-megabyte payload", () => {
    const payload = JSON.stringify({ data: "x".repeat(1024 * 1024) });
    const envelope = sealEnvelope(payload, passphrase);
    expect(openEnvelope(envelope, passphrase)).toBe(payload);
  });

  it("opens with the same WebCrypto steps the dossier uses", async () => {
    const payload = JSON.stringify({ hello: "browser" });
    const envelope = sealEnvelope(payload, passphrase);
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: Buffer.from(envelope.salt, "base64"), iterations: envelope.iterations, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Buffer.from(envelope.iv, "base64") },
      key,
      Buffer.from(envelope.data, "base64"),
    );
    expect(new TextDecoder().decode(plain)).toBe(payload);
  });

  it("accepts both the JSON package and the HTML dossier", () => {
    const payload = JSON.stringify({ hello: "world" });
    const envelope = sealEnvelope(payload, passphrase);
    expect(openEnvelope(envelopeFromFile(JSON.stringify(envelope)), passphrase)).toBe(payload);
    expect(openEnvelope(envelopeFromFile(`  ${JSON.stringify(envelope)}\n`), passphrase)).toBe(payload);
    const html = renderHandoverDossier(envelope);
    expect(html).toContain('id="managr-package"');
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("frame-src blob:");
    expect(html).toContain('id="workspace"');
    expect(html).toContain('id="nav"');
    expect(html).toContain('id="view"');
    expect(html).toContain('id="search"');
    expect(html).toContain("createObjectURL");
    expect(html).not.toContain("hello");
    expect(openEnvelope(envelopeFromFile(html), passphrase)).toBe(payload);
  });

  it("ships a syntactically valid explorer script and no unresolved interpolation", () => {
    const envelope = sealEnvelope(JSON.stringify({ hello: "explorer" }), passphrase);
    const html = renderHandoverDossier(envelope);
    expect(html).not.toContain("${");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    expect(scripts).toHaveLength(1);
    expect(() => new Function(scripts[0])).not.toThrow();
    expect(html).toContain('id="unlock-wrap"');
    expect(html).toContain('id="sidebar"');
    expect(html).toContain('id="main"');
    expect(html).toContain('id="lock"');
    expect(html).toContain("var statusMessage = document.getElementById('status')");
    expect(html).not.toContain("var status = document.getElementById('status')");
  });

  it("refuses text that is not a package", () => {
    expect(() => envelopeFromFile("not a package")).toThrow(/managr/i);
    expect(() => envelopeFromFile("{bad json")).toThrow(/JSON/i);
    expect(() => envelopeFromFile("<html></html>")).toThrow(/dossier/i);
    expect(() => envelopeFromFile(JSON.stringify({ format: "other" }))).toThrow(/not a managr/i);
  });
});
