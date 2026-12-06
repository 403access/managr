import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb, openDatabase } from "@/db/client";
import { companies, customers, documents, handoverItems, handovers, invoiceLines, invoices } from "@/db/schema";

const repo = process.cwd();
let dir = "";

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-invoice-handovers-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(dir, "src/db/migrations"), { recursive: true });
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  const db = openDatabase(path.join(dir, "data", "managr.db"));
  const companyId = Number(
    db.insert(companies).values({
      legalName: "Backfill UG (haftungsbeschränkt)",
      legalForm: "ug",
      street: "Teststraße 1",
      postalCode: "10115",
      city: "Berlin",
      country: "Deutschland",
      taxNumber: "30/123/45678",
      vatId: "DE123456789",
      registerCourt: "Amtsgericht Berlin-Charlottenburg",
      registerNumber: "HRB 123456 B",
      managingDirector: "Mara Elling",
      iban: "DE89 3704 0044 0532 0130 00",
      bic: "COBADEFFXXX",
      email: "hallo@backfill.example",
      shareCapitalCents: 100_000,
      foundingDate: "2026-01-01",
      isActive: true,
    }).run().lastInsertRowid,
  );
  const customerId = Number(
    db.insert(customers).values({
      companyId,
      name: "Backfill Kunde GmbH",
      street: "Kundenweg 2",
      postalCode: "10115",
      city: "Berlin",
      country: "Deutschland",
      email: "kunde@backfill.example",
      vatId: "DE987654321",
    }).run().lastInsertRowid,
  );
  const invoiceId = Number(
    db.insert(invoices).values({
      companyId,
      customerId,
      number: "RE-2026-0001",
      status: "issued",
      issueDate: "2026-05-01",
      serviceDate: "2026-05-01",
      dueDate: "2026-05-15",
    }).run().lastInsertRowid,
  );
  db.insert(invoiceLines).values({
    invoiceId,
    position: 1,
    description: "Leistung",
    quantityMilli: 1000,
    unitNetCents: 50_000,
    vatBps: 1900,
  }).run();
});

afterAll(() => {
  process.chdir(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

function runBackfill(): string {
  return execFileSync(path.join(repo, "node_modules", ".bin", "tsx"), ["--tsconfig", path.join(repo, "tsconfig.json"), path.join(repo, "scripts/backfill-invoice-handovers.ts")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--conditions=react-server"].filter(Boolean).join(" "),
    },
  });
}

describe("invoice handover backfill", () => {
  it("creates the missing PDF and handover once, then reports the second run as unchanged", () => {
    const first = runBackfill();
    expect(first).toContain("1 finalized invoice(s)");
    expect(first).toContain("1 new handover(s), 1 new invoice PDF(s)");
    process.chdir(dir);
    const db = getDb();
    const handover = db.select().from(handovers).get()!;
    expect(handover.origin).toBe("invoice");
    expect(handover.status).toBe("active");
    const document = db.select().from(documents).where(eq(documents.sourceInvoiceId, 1)).get()!;
    expect(document.category).toBe("invoice");
    expect(document.mimeType).toBe("application/pdf");
    expect(fs.readFileSync(path.join(dir, "data", "uploads", document.storedName)).subarray(0, 5).toString()).toBe("%PDF-");
    const items = db.select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all();
    expect(items.some((item) => item.kind === "invoice" && item.refId === 1)).toBe(true);
    expect(items.some((item) => item.kind === "document" && item.refId === document.id)).toBe(true);

    const second = runBackfill();
    expect(second).toContain("0 new handover(s), 0 new invoice PDF(s), 1 unchanged");
    expect(db.select().from(handovers).all()).toHaveLength(1);
    expect(db.select().from(documents).where(eq(documents.sourceInvoiceId, 1)).all()).toHaveLength(1);
    expect(db.select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all()).toHaveLength(items.length);
  });
});
