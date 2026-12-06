import fs from "fs";
import os from "os";
import path from "path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), unstable_rethrow: vi.fn() }));

import { getDb } from "@/db/client";
import {
  companies,
  customers,
  documents,
  handoverEvents,
  handoverItems,
  handovers,
  invoices,
  journalEntries,
  projects,
  tasks,
  vaultEntries,
} from "@/db/schema";
import {
  addHandoverNote,
  deleteHandover,
  deleteVaultEntry,
  importHandover,
  moveHandover,
  removeHandoverItem,
  revealVaultSecret,
  saveHandover,
  saveHandoverScope,
  saveInvoice,
  saveVaultEntry,
  sealHandover,
} from "@/server/actions";
import { decryptLocal, encryptLocal, sealEnvelope, sha256Hex } from "@/server/crypto";
import { ensureInvoiceDocument, ensureInvoiceHandover } from "@/server/invoice-handover";
import { loadInvoice } from "@/server/queries";
import { saveBytes } from "@/server/files";
import { initialState } from "@/server/form";
import { loadHandover } from "@/server/queries";
import { findTool, runTool } from "@/server/tools";
import { handoverView, handoversView, vaultView } from "@/server/views";
import { GET as getDossier } from "@/app/handovers/[id]/dossier/route";
import { GET as getPackage } from "@/app/handovers/[id]/package/route";

const repo = process.cwd();
const passphrase = "Correct-Horse-9-Battery";
let dir = "";
let sequence = 0;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-handover-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(dir, "src/db/migrations"), { recursive: true });
  // The invoice PDF template resolves its fonts from the working directory.
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"), "dir");
  process.chdir(dir);
  getDb();
});

afterAll(() => {
  process.chdir(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

function unique(prefix: string): string {
  sequence += 1;
  return `${prefix} ${Date.now()}-${sequence}`;
}

function form(values: Record<string, string | number | undefined>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) data.set(key, String(value));
  }
  return data;
}

function toolData<T>(result: Awaited<ReturnType<typeof runTool>>): T {
  if (!result.ok) throw new Error(result.error);
  return result.data as T;
}

function activeCompanyId(): number {
  const db = getDb();
  const row = db.select().from(companies).where(eq(companies.isActive, true)).get()
    ?? db.select().from(companies).all()[0];
  if (!row) throw new Error("No company in test database.");
  return row.id;
}

function createCustomer(name = unique("Kunde")): number {
  return Number(
    getDb()
      .insert(customers)
      .values({ companyId: activeCompanyId(), name, email: "kunde@example.test" })
      .run().lastInsertRowid,
  );
}

function createProject(customerId: number | null = null, name = unique("Projekt")): number {
  return Number(
    getDb()
      .insert(projects)
      .values({ companyId: activeCompanyId(), customerId, name, status: "active", startedOn: "2026-01-10", notes: "Interne Projektnotiz" })
      .run().lastInsertRowid,
  );
}

function createTask(projectId: number, title = unique("Aufgabe"), deliverable = false): number {
  return Number(
    getDb()
      .insert(tasks)
      .values({
        companyId: activeCompanyId(),
        projectId,
        title,
        status: "doing",
        deliverable,
        taskType: "development",
        notes: "Aufgabennotiz",
      })
      .run().lastInsertRowid,
  );
}

function createInvoice(customerId: number, number = unique("RE")): number {
  return Number(
    getDb()
      .insert(invoices)
      .values({
        companyId: activeCompanyId(),
        customerId,
        number,
        status: "issued",
        issueDate: "2026-02-01",
        serviceDate: "2026-02-01",
        dueDate: "2026-02-15",
      })
      .run().lastInsertRowid,
  );
}

function createDocument(title = unique("Dokument"), body = "interner Entwurf"): { id: number; sha256: string } {
  const stored = saveBytes(Buffer.from(body), `${title.replace(/\s+/g, "-")}.txt`, "text/plain");
  const id = Number(
    getDb()
      .insert(documents)
      .values({
        companyId: activeCompanyId(),
        title,
        category: "other",
        fileName: stored.fileName,
        storedName: stored.storedName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        notes: "Dokumentnotiz",
        uploadedAt: new Date().toISOString(),
      })
      .run().lastInsertRowid,
  );
  return { id, sha256: sha256Hex(body) };
}

function createCredential(projectId: number | null, label = unique("Zugang"), secret = "staging-password-123"): number {
  return Number(
    getDb()
      .insert(vaultEntries)
      .values({
        companyId: activeCompanyId(),
        projectId,
        label,
        username: "deploy",
        secretCiphertext: encryptLocal(secret),
        secretHint: `••••${secret.slice(-4)}`,
        url: "https://staging.example.test",
        notes: "Zugangsnotiz",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run().lastInsertRowid,
  );
}

async function createHandover(title = unique("Übergabe"), projectId: number | null = null, extra: Record<string, string | number> = {}): Promise<number> {
  const result = await saveHandover(initialState, form({ title, projectId: projectId ?? "", ...extra }));
  expect(result.error).toBe("");
  const row = getDb().select().from(handovers).where(eq(handovers.title, title)).get();
  if (!row) throw new Error("Handover was not created.");
  return row.id;
}

function scopeForm(handoverId: number, ids: { tasks?: number[]; invoices?: number[]; documents?: number[]; credentials?: number[] }, includeProject = true): FormData {
  const data = form({ id: handoverId, includeProject: includeProject ? "on" : "" });
  for (const id of ids.tasks ?? []) data.append("task", String(id));
  for (const id of ids.invoices ?? []) data.append("invoice", String(id));
  for (const id of ids.documents ?? []) data.append("document", String(id));
  for (const id of ids.credentials ?? []) data.append("credential", String(id));
  return data;
}

async function seal(handoverId: number, secret = passphrase) {
  return sealHandover(initialState, form({ id: handoverId, passphrase: secret, passphraseConfirm: secret }));
}

function sealedRow(handoverId: number) {
  return getDb().select().from(handovers).where(eq(handovers.id, handoverId)).get();
}

function packageText(handoverId: number): string {
  const row = sealedRow(handoverId);
  if (!row?.packageFileName) throw new Error("No package.");
  return fs.readFileSync(path.join(dir, "data", "handovers", row.packageFileName), "utf8");
}

function dossierText(handoverId: number): string {
  const row = sealedRow(handoverId);
  if (!row?.packageHtmlName) throw new Error("No dossier.");
  return fs.readFileSync(path.join(dir, "data", "handovers", row.packageHtmlName), "utf8");
}

function importPackage(text: string, secret = passphrase, name = "handover.managr-handover", type = "application/json") {
  const data = new FormData();
  data.set("package", new File([text], name, { type }));
  data.set("passphrase", secret);
  return importHandover(initialState, data);
}

async function importOk(text: string, secret = passphrase) {
  const result = await importPackage(text, secret);
  expect(result.error).toBe("");
}

function activeHandover(handoverId: number) {
  const db = getDb();
  return db.select().from(handovers).where(and(eq(handovers.id, handoverId), eq(handovers.companyId, activeCompanyId()))).get();
}

describe("handover end to end", () => {
  it("seals a full project, imports it once, and keeps invoices out of the books", async () => {
    const company = getDb().select().from(companies).where(eq(companies.isActive, true)).get()!;
    const customerId = createCustomer("Beispiel GmbH");
    const projectId = createProject(customerId, "Website Relaunch");
    const taskId = createTask(projectId, "Startseite umsetzen", true);
    const invoiceId = createInvoice(customerId, "RE-2026-9007");
    const document = createDocument("Konzept", "streng-geheimer-entwurf");
    const credentialId = createCredential(projectId, "Staging", "staging-password-123");
    const baselineInvoices = getDb().select().from(invoices).all().length;
    const baselineJournal = getDb().select().from(journalEntries).all().length;

    const handoverId = await createHandover("Übergabe Website", projectId, { recipient: "Neue Agentur GmbH", recipientEmail: "team@agentur.test", note: "Passwörter nach dem Import ändern.", expiresOn: "2026-12-31" });
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskId], invoices: [invoiceId], documents: [document.id], credentials: [credentialId] }))).error).toBe("");
    expect((await addHandoverNote(initialState, form({ id: handoverId, title: "Zugang", body: "VPN-Zugang liegt im Passwort." }))).error).toBe("");

    const detail = handoverView(handoverId);
    expect(detail?.counts).toEqual({ tasks: 1, deliverables: 1, invoices: 1, documents: 1, credentials: 1, notes: 1 });
    expect(detail?.tasks[0]?.selected).toBe(true);
    expect(detail?.invoices[0]?.selected).toBe(true);

    expect((await seal(handoverId, "short")).error).toContain("12");
    expect((await sealHandover(initialState, form({ id: handoverId, passphrase, passphraseConfirm: "Different-Passphrase-9" }))).error).toContain("do not match");
    expect((await seal(handoverId)).error).toBe("");

    const sealed = sealedRow(handoverId)!;
    expect(sealed.status).toBe("sealed");
    expect(sealed.packageFileName).toMatch(/\.managr-handover$/);
    expect(sealed.packageHtmlName).toMatch(/\.html$/);
    expect(sealed.packageSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sealed.packageSizeBytes).toBeGreaterThan(0);
    expect(sealed.expiresOn).toBe("2026-12-31");
    // The selected document and the generated invoice PDF.
    expect(handoverView(handoverId)?.counts.documents).toBe(2);

    const text = packageText(handoverId);
    expect(text).not.toContain("staging-password-123");
    expect(text).not.toContain("Startseite umsetzen");
    expect(text).not.toContain("streng-geheimer-entwurf");
    expect(dossierText(handoverId)).not.toContain("staging-password-123");
    expect(dossierText(handoverId)).toContain('id="managr-package"');
    expect(dossierText(handoverId)).toContain("connect-src 'none'");
    expect(dossierText(handoverId)).toContain('id="workspace"');
    expect(dossierText(handoverId)).toContain('id="nav"');
    expect(dossierText(handoverId)).toContain("frame-src blob:");

    await importOk(text);
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).get()!;
    expect(accepted.sourceCompany).toBe(company.legalName);
    expect(accepted.sourceRef).toMatch(/^[a-f0-9]{64}$/);
    expect(accepted.expiresOn).toBe("2026-12-31");
    const newProject = getDb().select().from(projects).where(eq(projects.id, accepted.projectId!)).get()!;
    expect(newProject.name).toBe("Website Relaunch");
    expect(newProject.customerId).toBeNull();
    expect(newProject.notes).toContain("Beispiel GmbH");

    const newTasks = getDb().select().from(tasks).where(eq(tasks.projectId, newProject.id)).all();
    expect(newTasks.map((task) => task.title)).toContain("Startseite umsetzen");
    const importedDocuments = getDb().select().from(documents).all().filter((row) => row.title === "Konzept");
    expect(importedDocuments).toHaveLength(2);
    const importedCredential = getDb().select().from(vaultEntries).all().find((row) => row.projectId === newProject.id && row.label === "Staging");
    expect(importedCredential).toBeTruthy();
    expect(decryptLocal(importedCredential!.secretCiphertext)).toBe("staging-password-123");
    expect(importedCredential!.secretCiphertext).not.toBe(getDb().select().from(vaultEntries).where(eq(vaultEntries.id, credentialId)).get()!.secretCiphertext);

    const importedItems = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, accepted.id)).all();
    const invoiceItem = importedItems.find((item) => item.kind === "invoice");
    expect(invoiceItem?.payloadJson).toContain("RE-2026-9007");
    expect(importedItems.find((item) => item.kind === "document" && item.label === "Konzept")?.checksum).toBe(sha256Hex("streng-geheimer-entwurf"));
    const invoiceDocument = importedItems.find((item) => item.kind === "document" && item.label === "Rechnung RE-2026-9007");
    expect(invoiceDocument?.checksum).toMatch(/^[a-f0-9]{64}$/);
    const generatedInvoice = getDb().select().from(documents).all().find((row) => row.title === "Rechnung RE-2026-9007");
    expect(generatedInvoice?.category).toBe("invoice");
    expect(generatedInvoice?.mimeType).toBe("application/pdf");
    expect(generatedInvoice?.fileName).toBe("RE-2026-9007.pdf");
    expect(generatedInvoice?.sizeBytes).toBeGreaterThan(0);
    const generatedBytes = fs.readFileSync(path.join(dir, "data", "uploads", generatedInvoice!.storedName));
    expect(generatedBytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(getDb().select().from(invoices).all()).toHaveLength(baselineInvoices);
    expect(getDb().select().from(journalEntries).all()).toHaveLength(baselineJournal);

    const importedView = handoverView(accepted.id)!;
    expect(importedView.canEdit).toBe(false);
    expect(importedView.nextStatuses).toEqual([]);
    expect(importedView.items.some((item) => item.kind === "invoice" && item.refId === null && item.invoice?.number === "RE-2026-9007")).toBe(true);
    expect((await seal(accepted.id)).error).toContain("draft");

    expect((await importPackage(text)).error).toContain("already imported");
    expect((await importPackage(dossierText(handoverId), passphrase, "dossier.html", "text/html")).error).toContain("already imported");
  });

  it("creates a draft handover and PDF when an invoice is issued through the tool", async () => {
    const customerId = toolData<{ id: number }>(
      await runTool("save_customer", {
        name: unique("Auto Kunde GmbH"),
        street: "Teststraße 4",
        postalCode: "10115",
        city: "Berlin",
        website: "https://auto-kunde.example",
      }),
    ).id;
    const draftId = toolData<{ invoiceId: number }>(
      await runTool("create_invoice", {
        customerId,
        issueDate: "2026-06-01",
        serviceDate: "2026-06-01",
        dueDate: "2026-06-15",
        lines: [{ description: "Leistung", quantity: "2", unitNet: "500,00", vatBps: 1900 }],
      }),
    ).invoiceId;
    const issuedData = toolData<{
      handover: { handoverId: number; documentId: number; createdHandover: boolean; createdDocument: boolean } | null;
      handoverError: string;
    }>(await runTool("issue_invoice", { invoiceId: draftId }));
    expect(issuedData.handoverError).toBe("");
    expect(issuedData.handover?.createdHandover).toBe(true);
    expect(issuedData.handover?.createdDocument).toBe(true);

    const handover = getDb().select().from(handovers).where(eq(handovers.id, issuedData.handover!.handoverId)).get()!;
    expect(handover.origin).toBe("invoice");
    expect(handover.status).toBe("draft");
    expect(handover.customerId).toBe(customerId);
    expect(handover.title).toContain("Auto Kunde");
    const document = getDb().select().from(documents).where(eq(documents.sourceInvoiceId, draftId)).get()!;
    expect(document.category).toBe("invoice");
    expect(fs.readFileSync(path.join(dir, "data", "uploads", document.storedName)).subarray(0, 5).toString()).toBe("%PDF-");
    const items = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all();
    expect(items.some((item) => item.kind === "invoice" && item.refId === draftId)).toBe(true);
    expect(items.some((item) => item.kind === "document" && item.refId === document.id)).toBe(true);
    expect(handoversView().handovers.find((row) => row.id === handover.id)?.origin).toBe("invoice");

    const again = await ensureInvoiceHandover(draftId);
    expect(again.createdHandover).toBe(false);
    expect(again.createdDocument).toBe(false);
    expect(getDb().select().from(handovers).where(eq(handovers.customerId, customerId)).all()).toHaveLength(1);
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all()).toHaveLength(items.length);
  });

  it("creates a draft handover when the invoice form issues directly", async () => {
    const customerId = toolData<{ id: number }>(
      await runTool("save_customer", {
        name: unique("Formular Kunde GmbH"),
        street: "Formularweg 5",
        postalCode: "10115",
        city: "Berlin",
      }),
    ).id;
    const payload = {
      invoiceId: null,
      customerMode: "existing",
      customerId,
      newCustomer: { kind: "business", name: "", street: "", postalCode: "", city: "", country: "Deutschland", email: "", vatId: "" },
      issueDate: "2026-07-01",
      serviceDate: "2026-07-01",
      dueDate: "2026-07-15",
      notes: "",
      buyerReference: "",
      amountDisplay: "net",
      lineGrouping: null,
      showCustomerInLines: true,
      showProjectInLines: true,
      lines: [{ description: "Leistung", quantity: "1", unitNet: "500,00", vatBps: 1900, descriptionEdited: false, timeEntryId: null, timeActivityId: null }],
    };
    await saveInvoice(initialState, form({ intent: "issue", payload: JSON.stringify(payload) }));
    const invoice = getDb().select().from(invoices).where(eq(invoices.customerId, customerId)).get()!;
    expect(invoice.status).toBe("issued");
    const handover = getDb().select().from(handovers).where(eq(handovers.customerId, customerId)).get()!;
    expect(handover.origin).toBe("invoice");
    expect(handover.status).toBe("draft");
    const document = getDb().select().from(documents).where(eq(documents.sourceInvoiceId, invoice.id)).get()!;
    expect(document.category).toBe("invoice");
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all().some((item) => item.kind === "invoice" && item.refId === invoice.id)).toBe(true);
  });

  it("replaces a draft invoice PDF when the invoice gets its final number", async () => {
    const customerId = toolData<{ id: number }>(
      await runTool("save_customer", {
        name: unique("Draft Final GmbH"),
        street: "Finalweg 6",
        postalCode: "10115",
        city: "Berlin",
      }),
    ).id;
    const draftId = toolData<{ invoiceId: number }>(
      await runTool("create_invoice", {
        customerId,
        issueDate: "2026-08-01",
        serviceDate: "2026-08-01",
        dueDate: "2026-08-15",
        lines: [{ description: "Leistung", quantity: "1", unitNet: "500,00", vatBps: 1900 }],
      }),
    ).invoiceId;
    const handoverId = await createHandover("Entwurf zu Final", null);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { invoices: [draftId] }, false))).error).toBe("");
    const draftDocument = await ensureInvoiceDocument(loadInvoice(draftId)!);
    expect(draftDocument.created).toBe(true);
    const draftRow = getDb().select().from(documents).where(eq(documents.id, draftDocument.documentId)).get()!;
    expect(draftRow.title).toBe(`Rechnung #${draftId}`);
    expect(draftRow.fileName).toBe(`rechnung-${draftId}.pdf`);
    const handoversBefore = getDb().select().from(handovers).all().length;

    const issued = toolData<{ handover: { handoverId: number; documentId: number } | null; handoverError: string }>(
      await runTool("issue_invoice", { invoiceId: draftId }),
    );
    expect(issued.handoverError).toBe("");
    expect(issued.handover?.handoverId).toBe(handoverId);
    expect(issued.handover?.documentId).toBe(draftDocument.documentId);
    const finalRow = getDb().select().from(documents).where(eq(documents.id, draftDocument.documentId)).get()!;
    expect(finalRow.title).toMatch(/^Rechnung RE-/);
    expect(finalRow.fileName).toMatch(/^RE-.*\.pdf$/);
    expect(getDb().select().from(documents).where(eq(documents.sourceInvoiceId, draftId)).all()).toHaveLength(1);
    const items = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handoverId)).all();
    expect(items.find((item) => item.kind === "invoice")?.label).toMatch(/^RE-/);
    expect(items.find((item) => item.kind === "document")?.label).toBe(finalRow.title);
    expect(getDb().select().from(handovers).all()).toHaveLength(handoversBefore);
  });

  it("adds a draft invoice as a generated PDF document", async () => {
    const customerId = createCustomer("Entwurf Kunde");
    const projectId = createProject(customerId, "Entwurf Projekt");
    const draftInvoiceId = Number(
      getDb()
        .insert(invoices)
        .values({ companyId: activeCompanyId(), customerId, number: null, status: "draft", issueDate: "2026-03-01", serviceDate: "2026-03-01", dueDate: "2026-03-15" })
        .run().lastInsertRowid,
    );
    const handoverId = await createHandover("Entwurf Rechnung", projectId);
    const view = handoverView(handoverId)!;
    expect(view.invoices.find((invoice) => invoice.id === draftInvoiceId)?.selected).toBe(true);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { invoices: [draftInvoiceId] }))).error).toBe("");
    expect((await seal(handoverId)).error).toBe("");

    await importOk(packageText(handoverId));
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).orderBy(handovers.id).all().at(-1)!;
    const generated = getDb().select().from(documents).all().find((row) => row.title === `Rechnung #${draftInvoiceId}`);
    expect(generated?.category).toBe("invoice");
    expect(generated?.mimeType).toBe("application/pdf");
    expect(generated?.sizeBytes).toBeGreaterThan(0);
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, accepted.id)).all().some((item) => item.kind === "invoice")).toBe(true);
  });

  it("validates drafts, passphrases, and every status transition", async () => {
    expect((await saveHandover(initialState, form({ projectId: "" }))).error).toContain("title");
    expect((await saveHandover(initialState, form({ title: unique("X"), projectId: 999_999 }))).error).toContain("Project");
    expect((await saveHandover(initialState, form({ title: unique("X"), expiresOn: "31.12.2026" }))).error).toContain("date");

    const emptyId = await createHandover("Leere Übergabe");
    expect((await seal(emptyId)).error).toContain("at least one");
    expect((await addHandoverNote(initialState, form({ id: emptyId, title: "Notiz", body: "Inhalt" }))).error).toBe("");

    expect((await moveHandover(initialState, form({ id: emptyId, status: "delivered" }))).error).toContain("Seal");
    expect((await moveHandover(initialState, form({ id: emptyId, status: "accepted" }))).error).toContain("Seal");
    expect((await moveHandover(initialState, form({ id: emptyId, status: "sealed" }))).error).toContain("passphrase");

    expect((await seal(emptyId)).error).toBe("");
    expect((await saveHandoverScope(initialState, scopeForm(emptyId, {}, false))).error).toContain("sealed");
    expect((await addHandoverNote(initialState, form({ id: emptyId, title: "Neu", body: "Neu" }))).error).toContain("sealed");
    expect((await deleteHandover(initialState, form({ id: emptyId }))).error).toContain("sealed");

    expect((await moveHandover(initialState, form({ id: emptyId, status: "delivered" }))).error).toBe("");
    expect((await moveHandover(initialState, form({ id: emptyId, status: "accepted" }))).error).toBe("");
    expect((await moveHandover(initialState, form({ id: emptyId, status: "revoked" }))).error).toContain("cannot");
    expect(sealedRow(emptyId)?.status).toBe("accepted");
    expect(getDb().select().from(handoverEvents).where(eq(handoverEvents.handoverId, emptyId)).all().map((event) => event.type)).toEqual(
      expect.arrayContaining(["sealed", "delivered", "accepted"]),
    );
  });

  it("hard deletes a draft and revokes a draft without a package", async () => {
    const projectId = createProject(null, unique("Draft Projekt"));
    const draftId = await createHandover("Zu löschender Entwurf", projectId);
    await addHandoverNote(initialState, form({ id: draftId, title: "Notiz", body: "Inhalt" }));
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, draftId)).all().length).toBeGreaterThan(0);
    expect(getDb().select().from(handoverEvents).where(eq(handoverEvents.handoverId, draftId)).all().length).toBeGreaterThan(0);

    expect((await deleteHandover(initialState, form({ id: draftId }))).error).toBe("");
    expect(sealedRow(draftId)).toBeUndefined();
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, draftId)).all()).toHaveLength(0);
    expect(getDb().select().from(handoverEvents).where(eq(handoverEvents.handoverId, draftId)).all()).toHaveLength(0);

    const revokedId = await createHandover("Widerrufener Entwurf", projectId);
    expect((await moveHandover(initialState, form({ id: revokedId, status: "revoked" }))).error).toBe("");
    expect(sealedRow(revokedId)?.status).toBe("revoked");
    expect((await seal(revokedId)).error).toContain("draft");
    expect((await deleteHandover(initialState, form({ id: revokedId }))).error).toContain("sealed");
  });

  it("seals and imports a project-less partial handover", async () => {
    const document = createDocument("Teilübergabe", "nur-dieses-dokument");
    const credentialId = createCredential(null, "Ohne Projekt", "project-less-secret");
    const title = unique("Teilübergabe");
    const handoverId = await createHandover(title, null, { expiresOn: "2027-01-31" });
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { documents: [document.id], credentials: [credentialId] }, false))).error).toBe("");
    await addHandoverNote(initialState, form({ id: handoverId, title: "Hinweis", body: "Nur ein Teil des Projekts." }));
    expect((await seal(handoverId)).error).toBe("");

    await importOk(packageText(handoverId));
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).orderBy(handovers.id).all().at(-1)!;
    const newProject = getDb().select().from(projects).where(eq(projects.id, accepted.projectId!)).get()!;
    expect(newProject.name).toBe(title);
    expect(newProject.notes).not.toContain("for ");
    expect(getDb().select().from(tasks).where(eq(tasks.projectId, newProject.id)).all()).toHaveLength(0);
    expect(getDb().select().from(documents).all().filter((row) => row.title === "Teilübergabe")).toHaveLength(2);
    expect(getDb().select().from(vaultEntries).all().filter((row) => row.label === "Ohne Projekt" && row.projectId === newProject.id)).toHaveLength(1);
    expect(accepted.expiresOn).toBe("2027-01-31");
  });

  it("rejects wrong passphrases, tampering, and malformed packages", async () => {
    const handoverId = await createHandover("Manipulationsziel", null);
    await addHandoverNote(initialState, form({ id: handoverId, title: "Notiz", body: "Inhalt" }));
    expect((await seal(handoverId)).error).toBe("");
    const text = packageText(handoverId);
    const acceptedBefore = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).all().length;

    expect((await importPackage(text, "Wrong-Passphrase-9")).error).toContain("passphrase");
    expect(getDb().select().from(handovers).where(eq(handovers.status, "accepted")).all()).toHaveLength(acceptedBefore);

    const envelope = JSON.parse(text) as { data: string };
    const tampered = JSON.stringify({ ...envelope, data: `${envelope.data.slice(0, -4)}AAAA` });
    expect((await importPackage(tampered)).error).toContain("changed");

    expect((await importPackage("not a package")).error).toContain("managr");
    expect((await importPackage("{bad json")).error).toContain("valid JSON");
    expect((await importPackage("<!doctype html><html></html>", passphrase, "empty.html", "text/html")).error).toContain("dossier");

    const wrongFormat = JSON.stringify(sealEnvelope(JSON.stringify({ format: "other", version: 1 }), passphrase));
    expect((await importPackage(wrongFormat)).error).toContain("version");
    const wrongVersion = JSON.stringify(sealEnvelope(JSON.stringify({ format: "managr-handover", version: 99 }), passphrase));
    expect((await importPackage(wrongVersion)).error).toContain("version");
    const missing = JSON.stringify(
      sealEnvelope(JSON.stringify({ format: "managr-handover", version: 1, handover: { title: "X" }, source: { projectName: "X" } }), passphrase),
    );
    expect((await importPackage(missing)).error).toContain("incomplete");
    const emptyDocument = JSON.stringify(
      sealEnvelope(
        JSON.stringify({
          format: "managr-handover",
          version: 1,
          handover: { title: "X", note: 123, recipient: 42 },
          source: { projectName: "X", projectStartedOn: "not-a-date", projectStatus: "invalid" },
          tasks: [],
          invoices: [],
          documents: [{ title: "Leer", fileName: "leer.txt", mimeType: "text/plain", dataBase64: "" }],
          credentials: [],
          notes: [],
        }),
        passphrase,
      ),
    );
    expect((await importPackage(emptyDocument)).error).toContain("empty");

    const beforeProjects = getDb().select().from(projects).all().length;
    const beforeDocuments = getDb().select().from(documents).all().length;
    expect((await importPackage(emptyDocument)).error).toContain("empty");
    expect(getDb().select().from(projects).all()).toHaveLength(beforeProjects);
    expect(getDb().select().from(documents).all()).toHaveLength(beforeDocuments);
  });

  it("sanitizes hostile package fields instead of trusting them", async () => {
    const payload = {
      format: "managr-handover",
      version: 1,
      createdAt: new Date().toISOString(),
      handover: { title: "Bösartiges Paket", recipient: 1, recipientEmail: null, note: 2, expiresOn: { bad: true } },
      source: { companyName: 3, companyLegalForm: null, projectName: "Projekt", projectCustomer: 4, projectNotes: 5, projectStartedOn: "bad", projectEndedOn: null, projectStatus: "hacked" },
      summary: null,
      tasks: [{ title: 6, notes: 7, status: "hacked", area: "hacked", taskType: "hacked", deliverable: true, dueDate: "bad", completedAt: null }],
      invoices: [{ number: 8, customerName: 9, issueDate: "bad", serviceDate: "bad", dueDate: "bad", status: "issued", notes: "", netCents: 1, vatCents: 0, grossCents: 1, lines: [] }],
      documents: [],
      credentials: [{ label: 10, username: 11, secret: "still-a-secret", url: "javascript:alert(1)", notes: 12 }],
      notes: [{ title: 13, body: 14 }],
    };
    const text = JSON.stringify(sealEnvelope(JSON.stringify(payload), passphrase));
    await importOk(text);
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).orderBy(handovers.id).all().at(-1)!;
    const project = getDb().select().from(projects).where(eq(projects.id, accepted.projectId!)).get()!;
    expect(project.status).toBe("active");
    expect(accepted.title).toBe("Bösartiges Paket");
    expect(accepted.recipient).toBe("");
    expect(accepted.note).toBe("");
    expect(accepted.expiresOn).toBeNull();
    const importedTask = getDb().select().from(tasks).where(eq(tasks.projectId, project.id)).get()!;
    expect(importedTask.title).toBe("Task");
    expect(importedTask.status).toBe("open");
    const importedCredential = getDb().select().from(vaultEntries).all().find((row) => row.projectId === project.id)!;
    expect(importedCredential.label).toBe("Credential");
    expect(importedCredential.url).toBe("");
    expect(decryptLocal(importedCredential.secretCiphertext)).toBe("still-a-secret");
    const importedNote = getDb().select().from(handoverItems).where(and(eq(handoverItems.handoverId, accepted.id), eq(handoverItems.kind, "note"))).get()!;
    expect(importedNote.label).toBe("Note");
    expect(importedNote.body).toBe("");
  });

  it("saves, reveals, updates, and hard deletes vault entries", async () => {
    const projectId = createProject(null, unique("Vault Projekt"));
    const otherProjectId = createProject(null, unique("Anderes Projekt"));

    expect((await saveVaultEntry(initialState, form({ secret: "x" }))).error).toContain("label");
    expect((await saveVaultEntry(initialState, form({ label: "X" }))).error).toContain("secret");
    expect((await saveVaultEntry(initialState, form({ label: "X", secret: "x", url: "ftp://example.test" }))).error).toContain("http");
    expect((await saveVaultEntry(initialState, form({ label: "X", secret: "x", projectId: 999_999 }))).error).toContain("Project");

    expect((await saveVaultEntry(initialState, form({ label: "GitHub", username: "octo", secret: "ghp_secret_1234", url: "https://github.com", notes: "Team", projectId }))).error).toBe("");
    const entry = getDb().select().from(vaultEntries).where(eq(vaultEntries.label, "GitHub")).get()!;
    expect(entry.secretHint).toBe("••••1234");
    expect(await revealVaultSecret(entry.id)).toBe("ghp_secret_1234");
    expect(JSON.stringify(vaultView())).not.toContain("ghp_secret_1234");
    expect(JSON.stringify(vaultView())).not.toContain('"secret"');
    expect(JSON.stringify(getDb().select().from(vaultEntries).all())).toContain("secretCiphertext");

    expect((await saveVaultEntry(initialState, form({ id: entry.id, label: "GitHub", username: "octo", secret: "", url: "https://github.com", projectId }))).error).toBe("");
    expect(await revealVaultSecret(entry.id)).toBe("ghp_secret_1234");
    expect((await saveVaultEntry(initialState, form({ id: entry.id, label: "GitHub", username: "octo", secret: "new-secret-5678", url: "https://github.com", projectId }))).error).toBe("");
    expect(await revealVaultSecret(entry.id)).toBe("new-secret-5678");
    expect(getDb().select().from(vaultEntries).where(eq(vaultEntries.id, entry.id)).get()?.secretHint).toBe("••••5678");

    const otherCredentialId = createCredential(otherProjectId, "Anderes Projekt", "other-secret");
    const handoverId = await createHandover("Falsches Projekt", projectId);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [otherCredentialId] }))).error).toContain("another project");

    expect((await deleteVaultEntry(initialState, form({ id: entry.id }))).error).toBe("");
    expect(getDb().select().from(vaultEntries).where(eq(vaultEntries.id, entry.id)).get()).toBeUndefined();
    await expect(revealVaultSecret(entry.id)).rejects.toThrow("not found");
    expect(JSON.stringify(vaultView())).not.toContain("GitHub");
  });

  it("rejects missing scope rows, missing files, and edits to sealed handovers", async () => {
    const projectId = createProject(null, unique("Fehler Projekt"));
    const taskId = createTask(projectId, "Fehler Aufgabe");
    const document = createDocument("Verschwindet", "verschwindet");
    const credentialId = createCredential(projectId, "Verschwindet auch", "secret-3333");
    const handoverId = await createHandover("Fehlertest", projectId);

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [999_999] }))).error).toContain("task");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { invoices: [999_999] }))).error).toContain("invoice");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { documents: [999_999] }))).error).toContain("document");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [999_999] }))).error).toContain("credential");
    expect((await addHandoverNote(initialState, form({ id: handoverId, title: "", body: "x" }))).error).toContain("title");
    expect((await addHandoverNote(initialState, form({ id: handoverId, title: "x", body: "" }))).error).toContain("empty");
    expect((await removeHandoverItem(initialState, form({ handoverId: 999_999, id: 1 }))).error).toContain("not found");

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskId], documents: [document.id], credentials: [credentialId] }))).error).toBe("");
    const storedRow = getDb().select().from(documents).where(eq(documents.id, document.id)).get()!;
    fs.rmSync(path.join(dir, "data", "uploads", storedRow.storedName));
    expect((await seal(handoverId)).error).toContain("missing");

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [credentialId] }, false))).error).toBe("");
    expect((await deleteVaultEntry(initialState, form({ id: credentialId }))).error).toBe("");
    expect((await seal(handoverId)).error).toContain("at least one");

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskId] }))).error).toBe("");
    expect((await seal(handoverId)).error).toBe("");
    expect((await saveHandover(initialState, form({ id: handoverId, title: "Neuer Titel", projectId }))).error).toContain("sealed");
    expect((await deleteHandover(initialState, form({ id: handoverId }))).error).toContain("sealed");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "revoked" }))).error).toBe("");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "accepted" }))).error).toContain("cannot");
  });

  it("validates the import form itself", async () => {
    expect((await importHandover(initialState, form({ passphrase }))).error).toContain("Choose");
    const empty = new FormData();
    empty.set("package", new File([], "empty.managr-handover", { type: "application/json" }));
    empty.set("passphrase", passphrase);
    expect((await importHandover(initialState, empty)).error).toContain("Choose");
    expect((await importPackage("random text", passphrase)).error).toContain("managr");
  });

  it("serves both package formats and records downloads", async () => {
    const handoverId = await createHandover("Download Test", null);
    await addHandoverNote(initialState, form({ id: handoverId, title: "Notiz", body: "Inhalt" }));
    expect((await seal(handoverId)).error).toBe("");

    const packageResponse = await getPackage(new Request(`http://localhost/handovers/${handoverId}/package`), { params: Promise.resolve({ id: String(handoverId) }) });
    expect(packageResponse.status).toBe(200);
    expect(packageResponse.headers.get("content-type")).toContain("application/json");
    expect(packageResponse.headers.get("content-disposition")).toContain("attachment");
    const packageBody = await packageResponse.text();
    expect(packageBody).not.toContain("Inhalt");

    const dossierResponse = await getDossier(new Request(`http://localhost/handovers/${handoverId}/dossier`), { params: Promise.resolve({ id: String(handoverId) }) });
    expect(dossierResponse.status).toBe(200);
    expect(dossierResponse.headers.get("content-type")).toContain("text/html");
    expect(dossierResponse.headers.get("content-disposition")).toContain("inline");
    const dossierBody = await dossierResponse.text();
    expect(dossierBody).toContain('id="managr-package"');
    expect(dossierBody).not.toContain("Inhalt");

    const missing = await getPackage(new Request("http://localhost/handovers/999999/package"), { params: Promise.resolve({ id: "999999" }) });
    expect(missing.status).toBe(404);
    const bad = await getPackage(new Request("http://localhost/handovers/nope/package"), { params: Promise.resolve({ id: "nope" }) });
    expect(bad.status).toBe(404);
    const draftId = await createHandover("Noch nicht versiegelt", null);
    const draft = await getPackage(new Request(`http://localhost/handovers/${draftId}/package`), { params: Promise.resolve({ id: String(draftId) }) });
    expect(draft.status).toBe(404);
    const draftDossier = await getDossier(new Request(`http://localhost/handovers/${draftId}/dossier`), { params: Promise.resolve({ id: String(draftId) }) });
    expect(draftDossier.status).toBe(404);
    const missingDossier = await getDossier(new Request("http://localhost/handovers/999999/dossier"), { params: Promise.resolve({ id: "999999" }) });
    expect(missingDossier.status).toBe(404);

    expect(handoversView().handovers.find((row) => row.id === handoverId)?.packageReady).toBe(true);
    await importOk(packageBody);
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).orderBy(handovers.id).all().at(-1)!;
    const importedPackage = await getPackage(new Request(`http://localhost/handovers/${accepted.id}/package`), { params: Promise.resolve({ id: String(accepted.id) }) });
    expect(importedPackage.status).toBe(404);

    const events = getDb().select().from(handoverEvents).where(eq(handoverEvents.handoverId, handoverId)).all();
    expect(events.filter((event) => event.type === "downloaded").map((event) => JSON.parse(event.detailJson).kind)).toEqual(
      expect.arrayContaining(["package", "dossier"]),
    );

    const dossierHandover = await createHandover("Dossier Import", null);
    await addHandoverNote(initialState, form({ id: dossierHandover, title: "Dossier", body: "Nur im Dossier" }));
    await seal(dossierHandover);
    const importedDossier = await importPackage(dossierText(dossierHandover), passphrase, "dossier.html", "text/html");
    expect(importedDossier.error).toBe("");
  });

  it("keeps a sealed package after the source rows are deleted", async () => {
    const customerId = createCustomer("Snapshot Kunde");
    const projectId = createProject(customerId, "Snapshot Projekt");
    const taskId = createTask(projectId, "Snapshot Aufgabe", true);
    const document = createDocument("Snapshot Dokument", "snapshot-inhalt");
    const credentialId = createCredential(projectId, "Snapshot Zugang", "snapshot-secret-4444");
    const handoverId = await createHandover("Snapshot Übergabe", projectId);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskId], documents: [document.id], credentials: [credentialId] }))).error).toBe("");
    expect((await seal(handoverId)).error).toBe("");
    const original = packageText(handoverId);

    const storedRow = getDb().select().from(documents).where(eq(documents.id, document.id)).get()!;
    fs.rmSync(path.join(dir, "data", "uploads", storedRow.storedName));
    getDb().update(documents).set({ deletedAt: new Date().toISOString() }).where(eq(documents.id, document.id)).run();
    getDb().update(tasks).set({ deletedAt: new Date().toISOString() }).where(eq(tasks.id, taskId)).run();
    getDb().update(projects).set({ deletedAt: new Date().toISOString() }).where(eq(projects.id, projectId)).run();
    expect((await deleteVaultEntry(initialState, form({ id: credentialId }))).error).toBe("");

    const response = await getPackage(new Request(`http://localhost/handovers/${handoverId}/package`), { params: Promise.resolve({ id: String(handoverId) }) });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(original);
    expect((await getDossier(new Request(`http://localhost/handovers/${handoverId}/dossier`), { params: Promise.resolve({ id: String(handoverId) }) })).status).toBe(200);

    await importOk(original);
    const accepted = getDb().select().from(handovers).where(eq(handovers.status, "accepted")).orderBy(handovers.id).all().at(-1)!;
    const newProject = getDb().select().from(projects).where(eq(projects.id, accepted.projectId!)).get()!;
    expect(newProject.name).toBe("Snapshot Projekt");
    expect(getDb().select().from(tasks).where(eq(tasks.projectId, newProject.id)).all().map((row) => row.title)).toContain("Snapshot Aufgabe");
    expect(getDb().select().from(documents).all().filter((row) => row.title === "Snapshot Dokument")).toHaveLength(2);
    expect(getDb().select().from(vaultEntries).all().filter((row) => row.label === "Snapshot Zugang" && row.projectId === newProject.id)).toHaveLength(1);
  });

  it("exposes only masked data through the tool registry", async () => {
    const projectId = createProject(null, unique("Tool Projekt"));
    const credentialId = createCredential(projectId, "Tool Zugang", "tool-secret-9876");
    const handoverId = await createHandover("Tool Übergabe", projectId);
    await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [credentialId] }));
    await seal(handoverId);

    const vault = await runTool("read_vault", {});
    expect(vault.ok).toBe(true);
    expect(JSON.stringify(vault)).not.toContain("tool-secret-9876");
    expect(JSON.stringify(vault)).not.toContain('"secret"');

    const list = await runTool("read_handovers", {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toContain("tool-secret-9876");
    expect(JSON.stringify(list)).toContain("Tool Übergabe");

    const detail = await runTool("read_handover", { handoverId });
    expect(detail.ok).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("tool-secret-9876");
    expect(JSON.stringify(detail)).toContain("••••9876");

    expect(findTool("seal_handover")).toBeUndefined();
    expect(findTool("import_handover")).toBeUndefined();
    expect(findTool("reveal_vault_secret")).toBeUndefined();
    const missing = await runTool("read_handover", { handoverId: 999_999 });
    expect(missing.ok).toBe(true);
    expect(JSON.stringify(missing)).toContain("not found");
  });

  it("filters tasks, invoices, and credentials to the handover project", async () => {
    const customerA = createCustomer("Kunde A");
    const customerB = createCustomer("Kunde B");
    const projectA = createProject(customerA, unique("Projekt A"));
    const projectB = createProject(customerB, unique("Projekt B"));
    const taskA = createTask(projectA, "Aufgabe A");
    const taskB = createTask(projectB, "Aufgabe B");
    const invoiceA = createInvoice(customerA, unique("RE-A"));
    const invoiceB = createInvoice(customerB, unique("RE-B"));
    const credentialA = createCredential(projectA, "Zugang A", "secret-a-1111");
    const credentialB = createCredential(projectB, "Zugang B", "secret-b-2222");

    const handoverId = await createHandover("Filter Test", projectA);
    const view = handoverView(handoverId)!;
    expect(view.tasks.map((task) => task.id)).toEqual([taskA]);
    expect(view.tasks.some((task) => task.id === taskB)).toBe(false);
    expect(view.invoices.map((invoice) => invoice.id)).toContain(invoiceA);
    expect(view.invoices.some((invoice) => invoice.id === invoiceB)).toBe(false);
    expect(view.credentials.map((credential) => credential.id)).toEqual([credentialA]);
    expect(view.credentials.some((credential) => credential.id === credentialB)).toBe(false);

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskA], invoices: [invoiceA], credentials: [credentialA] }))).error).toBe("");
    const selected = handoverView(handoverId)!;
    expect(selected.tasks.find((task) => task.id === taskA)?.selected).toBe(true);
    expect(selected.invoices.find((invoice) => invoice.id === invoiceA)?.selected).toBe(true);
    expect(selected.credentials.find((credential) => credential.id === credentialA)?.selected).toBe(true);

    const list = handoversView();
    expect(list.handovers.find((handover) => handover.id === handoverId)?.counts).toMatchObject({ tasks: 1, invoices: 1, credentials: 1 });
  });

  it("isolates handovers and vault entries by company and allows a cross-company import", async () => {
    const db = getDb();
    const firstCompanyId = activeCompanyId();
    const firstProjectId = createProject(null, unique("Firma Eins Projekt"));
    const handoverId = await createHandover("Firmenübergabe", null);
    await addHandoverNote(initialState, form({ id: handoverId, title: "Notiz", body: "Inhalt" }));
    await seal(handoverId);
    const text = packageText(handoverId);
    const firstCredentialId = createCredential(null, "Firma Eins Zugang", "company-one-secret");

    const secondCompanyId = Number(
      db.insert(companies).values({ legalName: "Zweite UG (haftungsbeschränkt)", legalForm: "ug", shareCapitalCents: 100, foundingDate: "2026-01-01", isActive: false }).run().lastInsertRowid,
    );
    db.update(companies).set({ isActive: false }).where(eq(companies.isActive, true)).run();
    db.update(companies).set({ isActive: true }).where(eq(companies.id, secondCompanyId)).run();
    try {
      expect(loadHandover(handoverId)).toBeUndefined();
      expect(handoverView(handoverId)).toBeNull();
      expect(handoversView().handovers.some((handover) => handover.id === handoverId)).toBe(false);
      expect(vaultView().entries.some((entry) => entry.label === "Firma Eins Zugang")).toBe(false);
      await expect(revealVaultSecret(firstCredentialId)).rejects.toThrow("not found");
      expect((await saveVaultEntry(initialState, form({ id: firstCredentialId, label: "Übernahme", secret: "x" }))).error).toContain("not found");
      expect((await saveVaultEntry(initialState, form({ label: "Neu", secret: "x", projectId: firstProjectId }))).error).toContain("Project");
      expect((await deleteVaultEntry(initialState, form({ id: firstCredentialId }))).error).toBe("");
      const blocked = await getPackage(new Request(`http://localhost/handovers/${handoverId}/package`), { params: Promise.resolve({ id: String(handoverId) }) });
      expect(blocked.status).toBe(404);

      await importOk(text);
      const accepted = db.select().from(handovers).where(eq(handovers.companyId, secondCompanyId)).get()!;
      expect(accepted.status).toBe("accepted");
      const newProject = db.select().from(projects).where(eq(projects.id, accepted.projectId!)).get()!;
      expect(newProject.companyId).toBe(secondCompanyId);
    } finally {
      db.update(companies).set({ isActive: false }).where(eq(companies.isActive, true)).run();
      db.update(companies).set({ isActive: true }).where(eq(companies.id, firstCompanyId)).run();
    }

    expect(activeHandover(handoverId)?.companyId).toBe(firstCompanyId);
    expect(getDb().select().from(vaultEntries).where(eq(vaultEntries.id, firstCredentialId)).get()).toBeTruthy();
    expect((await getPackage(new Request(`http://localhost/handovers/${handoverId}/package`), { params: Promise.resolve({ id: String(handoverId) }) })).status).toBe(200);
  });

  it("removes a draft item and rejects a scope task from another project", async () => {
    const projectA = createProject(null, unique("Scope A"));
    const projectB = createProject(null, unique("Scope B"));
    const taskA = createTask(projectA, "Scope Aufgabe A");
    const taskB = createTask(projectB, "Scope Aufgabe B");
    const handoverId = await createHandover("Scope Test", projectA);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskA] }))).error).toBe("");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { tasks: [taskB] }))).error).toContain("another project");

    const note = await addHandoverNote(initialState, form({ id: handoverId, title: "Entfernbar", body: "Inhalt" }));
    expect(note.error).toBe("");
    const noteItem = getDb().select().from(handoverItems).where(and(eq(handoverItems.handoverId, handoverId), eq(handoverItems.kind, "note"))).get()!;
    expect((await removeHandoverItem(initialState, form({ handoverId, id: noteItem.id }))).error).toBe("");
    expect(getDb().select().from(handoverItems).where(eq(handoverItems.id, noteItem.id)).get()).toBeUndefined();
  });
});
