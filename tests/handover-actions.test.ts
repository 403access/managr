import fs from "fs";
import os from "os";
import path from "path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), unstable_rethrow: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
}));

import { getDb } from "@/db/client";
import {
  companies,
  customers,
  documents,
  handoverEvents,
  handoverItems,
  handoverProjects,
  handoverUpdates,
  handovers,
  invoices,
  journalEntries,
  projects,
  tasks,
  vaultEntries,
} from "@/db/schema";
import {
  addHandoverUpdate,
  deleteHandover,
  deleteVaultEntry,
  exportHandoverSnapshot,
  importHandover,
  moveHandover,
  removeHandoverItem,
  removeHandoverUpdate,
  revealVaultSecret,
  saveHandover,
  saveHandoverScope,
  saveHandoverShare,
  saveVaultEntry,
} from "@/server/actions";
import { decryptLocal, encryptLocal, sealEnvelope, sha256Hex } from "@/server/crypto";
import { ensureInvoiceDocument, ensureInvoiceHandover } from "@/server/invoice-handover";
import { loadHandover, loadInvoice } from "@/server/queries";
import { portalAccess } from "@/server/portal";
import { unlockPortal } from "@/server/portal-actions";
import { findTool, runTool } from "@/server/tools";
import { handoverView, handoversView, portalView, vaultView } from "@/server/views";
import { initialState } from "@/server/form";
import { saveBytes } from "@/server/files";
import { GET as getDossier } from "@/app/handovers/[id]/dossier/route";
import { GET as getPackage } from "@/app/handovers/[id]/package/route";
import { GET as getPortalDocument } from "@/app/portal/[token]/documents/[id]/route";

const repo = process.cwd();
const passphrase = "Correct-Horse-9-Battery";
let dir = "";
let sequence = 0;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-collaboration-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(dir, "src/db/migrations"), { recursive: true });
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

function createCustomer(name = unique("Kunde GmbH"), email = "kunde@example.test"): number {
  return Number(
    getDb()
      .insert(customers)
      .values({
        companyId: activeCompanyId(),
        name,
        street: "Kundenweg 2",
        postalCode: "10115",
        city: "Berlin",
        country: "Deutschland",
        email,
      })
      .run().lastInsertRowid,
  );
}

function createProject(customerId: number | null = null, name = unique("Projekt")): number {
  return Number(
    getDb()
      .insert(projects)
      .values({ companyId: activeCompanyId(), customerId, name, status: "active", startedOn: "2026-01-10", notes: "Projektnotiz" })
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

async function createHandover(title = unique("Zusammenarbeit"), customerId: number | null = null): Promise<number> {
  const result = await saveHandover(initialState, form({ title, customerId: customerId ?? "", note: "Begleitnotiz" }));
  expect(result.error).toBe("");
  const row = getDb().select().from(handovers).where(eq(handovers.title, title)).get();
  if (!row) throw new Error("Collaboration was not created.");
  return row.id;
}

type ScopeInput = {
  projects?: number[];
  documents?: { id: number; placement?: number | null }[];
  invoices?: number[];
  credentials?: number[];
};

function scopeForm(handoverId: number, input: ScopeInput): FormData {
  const data = form({ id: handoverId });
  for (const id of input.projects ?? []) data.append("project", String(id));
  for (const document of input.documents ?? []) {
    data.append("document", String(document.id));
    data.set(`placement:${document.id}`, document.placement == null ? "" : String(document.placement));
  }
  for (const id of input.invoices ?? []) data.append("invoice", String(id));
  for (const id of input.credentials ?? []) data.append("credential", String(id));
  return data;
}

async function saveScope(handoverId: number, input: ScopeInput): Promise<void> {
  const result = await saveHandoverScope(initialState, scopeForm(handoverId, input));
  expect(result.error).toBe("");
}

async function exportSnapshot(handoverId: number, secret = passphrase) {
  return exportHandoverSnapshot(initialState, form({ id: handoverId, passphrase: secret, passphraseConfirm: secret }));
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

async function enableShare(
  handoverId: number,
  input: { passphrase?: string; expiresAt?: string; regenerate?: boolean } = {},
): Promise<string> {
  const result = await saveHandoverShare(
    initialState,
    form({
      id: handoverId,
      shareEnabled: "on",
      passphrase: input.passphrase ?? "",
      shareExpiresAt: input.expiresAt ?? "",
      regenerateToken: input.regenerate ? "on" : "",
    }),
  );
  expect(result.error).toBe("");
  const row = sealedRow(handoverId);
  if (!row?.shareToken) throw new Error("No share token.");
  return row.shareToken;
}

async function addUpdate(handoverId: number, title: string, body: string, projectId: number | null = null, visible = true): Promise<void> {
  const data = form({ id: handoverId, title, body, projectId: projectId ?? "" });
  if (visible) data.set("visible", "on");
  const result = await addHandoverUpdate(initialState, data);
  expect(result.error).toBe("");
}

async function unlock(token: string, secret: string): Promise<void> {
  await unlockPortal(form({ token, passphrase: secret }));
}

describe("live collaboration", () => {
  it("builds a multi-project dashboard with overall and project documents", async () => {
    const customerId = createCustomer();
    const projectA = createProject(customerId, unique("Projekt A"));
    const projectB = createProject(customerId, unique("Projekt B"));
    const taskA = createTask(projectA, "Aufgabe A");
    const taskB = createTask(projectB, "Aufgabe B", true);
    const invoiceId = createInvoice(customerId);
    const overall = createDocument("Gesamtdokument", "gesamt");
    const documentA = createDocument("Projektdokument A", "projekt-a");
    const documentB = createDocument("Projektdokument B", "projekt-b");
    const credentialId = createCredential(projectA, "Zugang A", "secret-a-1234");
    const handoverId = await createHandover("Live Zusammenarbeit", customerId);

    await saveScope(handoverId, {
      projects: [projectA, projectB],
      documents: [
        { id: overall.id, placement: null },
        { id: documentA.id, placement: projectA },
        { id: documentB.id, placement: projectB },
      ],
      invoices: [invoiceId],
      credentials: [credentialId],
    });
    await addUpdate(handoverId, "Kickoff", "Die Zusammenarbeit beginnt.", null, true);
    await addUpdate(handoverId, "Projekt A", "Erste Aufgaben sind fertig.", projectA, true);
    await addUpdate(handoverId, "Intern", "Nur für uns.", null, false);

    const view = handoverView(handoverId)!;
    expect(view.handover.status).toBe("active");
    expect(view.canEdit).toBe(true);
    expect(view.selectedProjects.map((project) => project.id).sort()).toEqual([projectA, projectB].sort());
    expect(view.projects.filter((project) => project.selected).map((project) => project.id).sort()).toEqual([projectA, projectB].sort());
    expect(view.documents.find((document) => document.id === overall.id)?.placement).toBeNull();
    expect(view.documents.find((document) => document.id === documentA.id)?.placement).toBe(projectA);
    expect(view.documents.find((document) => document.id === documentB.id)?.placement).toBe(projectB);
    expect(view.tasks.map((task) => task.id).sort()).toEqual([taskA, taskB].sort());
    expect(view.tasks.find((task) => task.id === taskA)?.projectName).toBeTruthy();
    expect(view.invoices.find((invoice) => invoice.id === invoiceId)?.selected).toBe(true);
    expect(view.counts.documents).toBe(3);
    expect(view.counts.tasks).toBe(2);
    expect(view.counts.invoices).toBe(1);
    expect(view.updates).toHaveLength(3);

    const token = await enableShare(handoverId);
    const portal = portalView(token)!;
    expect(portal.handover.status).toBe("active");
    expect(portal.projects).toHaveLength(2);
    expect(portal.projects.find((project) => project.id === projectA)?.documents).toHaveLength(1);
    expect(portal.projects.find((project) => project.id === projectB)?.documents).toHaveLength(1);
    expect(portal.overallDocuments.map((document) => document.id)).toEqual([overall.id]);
    expect(portal.updates).toHaveLength(2);
    expect(portal.updates.some((update) => update.title === "Intern")).toBe(false);
    expect(portal.stats).toMatchObject({ projects: 2, documents: 3, updates: 2, invoices: 1 });
    expect((await portalAccess(token)).kind).toBe("ok");

    const list = handoversView();
    const entry = list.handovers.find((row) => row.id === handoverId)!;
    expect(entry.projectCount).toBe(2);
    expect(entry.updateCount).toBe(3);
    expect(entry.shareEnabled).toBe(true);
  });

  it("keeps the collaboration editable through the status lifecycle and after a snapshot", async () => {
    const customerId = createCustomer();
    const projectId = createProject(customerId, unique("Status Projekt"));
    const document = createDocument("Status Dokument", "status");
    const handoverId = await createHandover("Status Zusammenarbeit", customerId);
    await saveScope(handoverId, { projects: [projectId], documents: [{ id: document.id, placement: projectId }] });

    expect((await moveHandover(initialState, form({ id: handoverId, status: "paused" }))).error).toBe("");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "completed" }))).error).toBe("");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "active" }))).error).toBe("");
    expect((await exportSnapshot(handoverId)).error).toBe("");
    expect(sealedRow(handoverId)?.status).toBe("active");
    expect(sealedRow(handoverId)?.packageFileName).toMatch(/\.managr-handover$/);
    expect(handoverView(handoverId)?.canEdit).toBe(true);

    expect((await moveHandover(initialState, form({ id: handoverId, status: "archived" }))).error).toBe("");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { projects: [projectId] }))).error).toContain("read-only");
    expect((await addHandoverUpdate(initialState, form({ id: handoverId, title: "Archiv", body: "x", visible: "on" }))).error).toContain("read-only");
    expect((await saveHandover(initialState, form({ id: handoverId, title: "Neu", customerId }))).error).toContain("read-only");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "completed" }))).error).toContain("cannot");
    expect((await moveHandover(initialState, form({ id: handoverId, status: "active" }))).error).toBe("");
    expect((await deleteHandover(initialState, form({ id: handoverId }))).error).toBe("");
    expect(sealedRow(handoverId)).toBeUndefined();
  });

  it("protects, rotates, expires, and revokes the customer link", async () => {
    const customerId = createCustomer();
    const document = createDocument("Link Dokument", "link");
    const handoverId = await createHandover("Link Zusammenarbeit", customerId);
    await saveScope(handoverId, { documents: [{ id: document.id, placement: null }] });

    cookieJar.clear();
    const token = await enableShare(handoverId, { passphrase: "Portal-Passphrase-9" });
    expect((await portalAccess(token)).kind).toBe("locked");
    await unlock(token, "Wrong-Passphrase-9");
    expect((await portalAccess(token)).kind).toBe("locked");
    await unlock(token, "Portal-Passphrase-9");
    expect((await portalAccess(token)).kind).toBe("ok");

    expect((await saveHandoverShare(initialState, form({ id: handoverId, shareEnabled: "on", passphrase: "Neue-Passphrase-9" }))).error).toBe("");
    expect((await portalAccess(token)).kind).toBe("locked");
    await unlock(token, "Neue-Passphrase-9");
    expect((await portalAccess(token)).kind).toBe("ok");

    const rotated = await enableShare(handoverId, { regenerate: true });
    expect(rotated).not.toBe(token);
    expect((await portalAccess(token)).kind).toBe("missing");
    expect((await portalAccess(rotated)).kind).toBe("locked");
    await unlock(rotated, "Neue-Passphrase-9");
    expect((await portalAccess(rotated)).kind).toBe("ok");

    expect((await saveHandoverShare(initialState, form({ id: handoverId, shareEnabled: "on", shareExpiresAt: "2020-01-01" }))).error).toBe("");
    expect((await portalAccess(rotated)).kind).toBe("missing");

    expect((await saveHandoverShare(initialState, form({ id: handoverId }))).error).toBe("");
    expect((await portalAccess(rotated)).kind).toBe("missing");
  });

  it("serves only linked portal documents and requires the passphrase", async () => {
    const customerId = createCustomer();
    const linked = createDocument("Portal Dokument", "portal-inhalt");
    const unlinked = createDocument("Nicht verlinkt", "geheim");
    const handoverId = await createHandover("Portal Dokumente", customerId);
    await saveScope(handoverId, { documents: [{ id: linked.id, placement: null }] });
    const token = await enableShare(handoverId);

    const response = await getPortalDocument(new Request(`http://localhost/portal/${token}/documents/${linked.id}`), {
      params: Promise.resolve({ token, id: String(linked.id) }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-disposition")).toContain("inline");

    const download = await getPortalDocument(new Request(`http://localhost/portal/${token}/documents/${linked.id}?download=1`), {
      params: Promise.resolve({ token, id: String(linked.id) }),
    });
    expect(download.headers.get("content-disposition")).toContain("attachment");

    const blocked = await getPortalDocument(new Request(`http://localhost/portal/${token}/documents/${unlinked.id}`), {
      params: Promise.resolve({ token, id: String(unlinked.id) }),
    });
    expect(blocked.status).toBe(404);

    const missing = await getPortalDocument(new Request("http://localhost/portal/nope/documents/1"), {
      params: Promise.resolve({ token: "nope", id: "1" }),
    });
    expect(missing.status).toBe(404);

    const protectedHandover = await createHandover("Geschützte Dokumente", customerId);
    await saveScope(protectedHandover, { documents: [{ id: linked.id, placement: null }] });
    const protectedToken = await enableShare(protectedHandover, { passphrase: "Portal-Passphrase-9" });
    cookieJar.clear();
    const locked = await getPortalDocument(new Request(`http://localhost/portal/${protectedToken}/documents/${linked.id}`), {
      params: Promise.resolve({ token: protectedToken, id: String(linked.id) }),
    });
    expect([302, 307]).toContain(locked.status);
    await unlock(protectedToken, "Portal-Passphrase-9");
    const opened = await getPortalDocument(new Request(`http://localhost/portal/${protectedToken}/documents/${linked.id}`), {
      params: Promise.resolve({ token: protectedToken, id: String(linked.id) }),
    });
    expect(opened.status).toBe(200);
  });

  it("exports and imports a snapshot without locking the collaboration", async () => {
    const customerId = createCustomer("Snapshot Kunde GmbH");
    const projectId = createProject(customerId, "Snapshot Projekt");
    const taskId = createTask(projectId, "Snapshot Aufgabe", true);
    const document = createDocument("Snapshot Dokument", "snapshot-inhalt");
    const credentialId = createCredential(projectId, "Snapshot Zugang", "snapshot-secret-4444");
    const invoiceId = createInvoice(customerId, "RE-2026-9007");
    const handoverId = await createHandover("Snapshot Zusammenarbeit", customerId);
    await saveScope(handoverId, {
      projects: [projectId],
      documents: [{ id: document.id, placement: projectId }],
      invoices: [invoiceId],
      credentials: [credentialId],
    });
    await addUpdate(handoverId, "Snapshot Update", "Sichtbar im Snapshot.", projectId, true);
    expect((await exportSnapshot(handoverId)).error).toBe("");
    const statusAfterExport = sealedRow(handoverId)?.status;
    expect(statusAfterExport).toBe("active");
    expect(handoverView(handoverId)?.canEdit).toBe(true);
    const text = packageText(handoverId);
    expect(text).not.toContain("snapshot-inhalt");
    expect(text).not.toContain("snapshot-secret-4444");
    expect(dossierText(handoverId)).toContain('id="workspace"');

    await importOk(text);
    const imported = getDb().select().from(handovers).where(eq(handovers.origin, "import")).get()!;
    expect(imported.status).toBe("active");
    const newProject = getDb().select().from(projects).where(eq(projects.id, imported.projectId!)).get()!;
    expect(newProject.name).toBe("Snapshot Projekt");
    expect(getDb().select().from(tasks).where(eq(tasks.projectId, newProject.id)).all().map((task) => task.title)).toContain("Snapshot Aufgabe");
    expect(getDb().select().from(handoverProjects).where(eq(handoverProjects.handoverId, imported.id)).all()).toHaveLength(1);
    expect(getDb().select().from(documents).all().filter((row) => row.title === "Snapshot Dokument")).toHaveLength(2);
    expect(getDb().select().from(vaultEntries).all().filter((row) => row.label === "Snapshot Zugang")).toHaveLength(2);
    const invoiceItem = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, imported.id)).all().find((item) => item.kind === "invoice");
    expect(invoiceItem?.payloadJson).toContain("RE-2026-9007");
    expect(getDb().select().from(handoverUpdates).where(eq(handoverUpdates.handoverId, imported.id)).all()).toHaveLength(1);
    expect((await importPackage(text)).error).toContain("already imported");

    const secondDocument = createDocument("Nach dem Export", "neu");
    await saveScope(handoverId, {
      projects: [projectId],
      documents: [
        { id: document.id, placement: projectId },
        { id: secondDocument.id, placement: null },
      ],
      invoices: [invoiceId],
      credentials: [credentialId],
    });
    expect((await exportSnapshot(handoverId)).error).toBe("");
    expect(sealedRow(handoverId)?.status).toBe("active");
  });

  it("adds issued invoices to the live collaboration", async () => {
    const customerId = toolData<{ id: number }>(
      await runTool("save_customer", {
        name: unique("Auto Kunde GmbH"),
        street: "Teststraße 4",
        postalCode: "10115",
        city: "Berlin",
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
    expect(handover.status).toBe("active");
    expect(handover.origin).toBe("invoice");
    expect(handover.customerId).toBe(customerId);
    const document = getDb().select().from(documents).where(eq(documents.sourceInvoiceId, draftId)).get()!;
    expect(document.category).toBe("invoice");
    expect(fs.readFileSync(path.join(dir, "data", "uploads", document.storedName)).subarray(0, 5).toString()).toBe("%PDF-");
    const items = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handover.id)).all();
    expect(items.some((item) => item.kind === "invoice" && item.refId === draftId)).toBe(true);
    expect(items.some((item) => item.kind === "document" && item.refId === document.id)).toBe(true);

    const again = await ensureInvoiceHandover(draftId);
    expect(again.createdHandover).toBe(false);
    expect(again.createdDocument).toBe(false);
    expect(getDb().select().from(handovers).where(eq(handovers.customerId, customerId)).all()).toHaveLength(1);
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
    const handoverId = await createHandover("Entwurf zu Final", customerId);
    await saveScope(handoverId, { invoices: [draftId] });
    const draftDocument = await ensureInvoiceDocument(loadInvoice(draftId)!);
    expect(draftDocument.created).toBe(true);
    const draftRow = getDb().select().from(documents).where(eq(documents.id, draftDocument.documentId)).get()!;
    expect(draftRow.title).toBe(`Rechnung #${draftId}`);

    const issued = toolData<{ handover: { handoverId: number; documentId: number } | null; handoverError: string }>(
      await runTool("issue_invoice", { invoiceId: draftId }),
    );
    expect(issued.handoverError).toBe("");
    expect(issued.handover?.handoverId).toBe(handoverId);
    expect(issued.handover?.documentId).toBe(draftDocument.documentId);
    const finalRow = getDb().select().from(documents).where(eq(documents.id, draftDocument.documentId)).get()!;
    expect(finalRow.title).toMatch(/^Rechnung RE-/);
    expect(getDb().select().from(documents).where(eq(documents.sourceInvoiceId, draftId)).all()).toHaveLength(1);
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

    expect((await saveVaultEntry(initialState, form({ id: entry.id, label: "GitHub", username: "octo", secret: "", url: "https://github.com", projectId }))).error).toBe("");
    expect(await revealVaultSecret(entry.id)).toBe("ghp_secret_1234");
    expect((await saveVaultEntry(initialState, form({ id: entry.id, label: "GitHub", username: "octo", secret: "new-secret-5678", url: "https://github.com", projectId }))).error).toBe("");
    expect(await revealVaultSecret(entry.id)).toBe("new-secret-5678");

    const otherCredentialId = createCredential(otherProjectId, "Anderes Projekt", "other-secret");
    const handoverId = await createHandover("Falsches Projekt", null);
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [otherCredentialId] }))).error).toBe("");

    expect((await deleteVaultEntry(initialState, form({ id: entry.id }))).error).toBe("");
    await expect(revealVaultSecret(entry.id)).rejects.toThrow("not found");
  });

  it("exposes only masked collaboration data through the tool registry", async () => {
    const customerId = createCustomer();
    const document = createDocument("Tool Dokument", "tool");
    const handoverId = await createHandover("Tool Zusammenarbeit", customerId);
    await saveScope(handoverId, { documents: [{ id: document.id, placement: null }] });
    await addUpdate(handoverId, "Tool Update", "Sichtbar", null, true);
    const token = await enableShare(handoverId, { passphrase: "Portal-Passphrase-9" });

    const list = await runTool("read_handovers", {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).toContain("Tool Zusammenarbeit");

    const detail = await runTool("read_handover", { handoverId });
    expect(detail.ok).toBe(true);
    expect(JSON.stringify(detail)).not.toContain(token);
    expect(findTool("seal_handover")).toBeUndefined();
    expect(findTool("import_handover")).toBeUndefined();
    expect(findTool("reveal_vault_secret")).toBeUndefined();
  });

  it("keeps portal and desk views isolated across companies", async () => {
    const db = getDb();
    const firstCompanyId = activeCompanyId();
    const customerId = createCustomer("Firma Eins Kunde");
    const document = createDocument("Firma Eins Dokument", "eins");
    const handoverId = await createHandover("Firma Eins Zusammenarbeit", customerId);
    await saveScope(handoverId, { documents: [{ id: document.id, placement: null }] });
    const token = await enableShare(handoverId);
    createCredential(null, "Firma Eins Zugang", "company-one-secret");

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
      expect((await portalAccess(token)).kind).toBe("ok");
      expect(portalView(token)?.handover.id).toBe(handoverId);
      expect((await saveHandoverShare(initialState, form({ id: handoverId, shareEnabled: "on" }))).error).toContain("not found");
    } finally {
      db.update(companies).set({ isActive: false }).where(eq(companies.isActive, true)).run();
      db.update(companies).set({ isActive: true }).where(eq(companies.id, firstCompanyId)).run();
    }
    expect((await portalAccess(token)).kind).toBe("ok");
  });

  it("rejects missing scope rows and invalid placements", async () => {
    const customerId = createCustomer();
    const projectId = createProject(customerId, unique("Scope Projekt"));
    const otherProjectId = createProject(customerId, unique("Anderes Scope Projekt"));
    const document = createDocument("Scope Dokument", "scope");
    const credentialId = createCredential(projectId, "Scope Zugang", "scope-secret");
    const handoverId = await createHandover("Scope Zusammenarbeit", customerId);

    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { projects: [999_999] }))).error).toContain("project");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { invoices: [999_999] }))).error).toContain("invoice");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { documents: [{ id: 999_999, placement: null }] }))).error).toContain("document");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { credentials: [999_999] }))).error).toContain("credential");
    expect((await saveHandoverScope(initialState, scopeForm(handoverId, { projects: [projectId], documents: [{ id: document.id, placement: otherProjectId }] }))).error).toContain("unselected");

    await saveScope(handoverId, { projects: [projectId], documents: [{ id: document.id, placement: projectId }], credentials: [credentialId] });
    const item = getDb().select().from(handoverItems).where(eq(handoverItems.handoverId, handoverId)).all().find((row) => row.kind === "document")!;
    expect((await removeHandoverItem(initialState, form({ handoverId, id: item.id }))).error).toBe("");
    const updateResult = await addHandoverUpdate(initialState, form({ id: handoverId, title: "Projekt", body: "x", projectId: otherProjectId, visible: "on" }));
    expect(updateResult.error).toContain("not part");
    await addUpdate(handoverId, "Entfernbar", "x", null, true);
    const update = getDb().select().from(handoverUpdates).where(eq(handoverUpdates.handoverId, handoverId)).get()!;
    expect((await removeHandoverUpdate(initialState, form({ handoverId, id: update.id }))).error).toBe("");
  });

  it("serves snapshot downloads and keeps the dossier explorer", async () => {
    const handoverId = await createHandover("Download Zusammenarbeit", null);
    const document = createDocument("Download Dokument", "download-geheim");
    await saveScope(handoverId, { documents: [{ id: document.id, placement: null }] });
    expect((await exportSnapshot(handoverId)).error).toBe("");

    const packageResponse = await getPackage(new Request(`http://localhost/handovers/${handoverId}/package`), { params: Promise.resolve({ id: String(handoverId) }) });
    expect(packageResponse.status).toBe(200);
    expect(packageResponse.headers.get("content-disposition")).toContain("attachment");
    expect(await packageResponse.text()).not.toContain("download-geheim");

    const dossierResponse = await getDossier(new Request(`http://localhost/handovers/${handoverId}/dossier`), { params: Promise.resolve({ id: String(handoverId) }) });
    expect(dossierResponse.status).toBe(200);
    const dossier = await dossierResponse.text();
    expect(dossier).toContain('id="workspace"');
    expect(dossier).toContain('id="nav"');
    expect(dossier).not.toContain("download-geheim");

    const draftId = await createHandover("Ohne Snapshot", null);
    expect((await getPackage(new Request(`http://localhost/handovers/${draftId}/package`), { params: Promise.resolve({ id: String(draftId) }) })).status).toBe(404);
  });
});
