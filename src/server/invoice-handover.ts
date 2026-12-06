import "server-only";
import fs from "fs";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { customers, documents, handoverEvents, handoverItems, handoverProjects, handovers, projects, tasks, timeEntries } from "@/db/schema";
import { invoicePdf, invoicePdfFilename, invoicePdfTitle } from "./invoice-pdf";
import { loadInvoice } from "./queries";
import { removeUpload, saveBytes, storedFilePath } from "./files";
import { sha256Hex } from "./crypto";

type Loaded = NonNullable<ReturnType<typeof loadInvoice>>;

export type InvoiceDocumentResult = {
  documentId: number;
  created: boolean;
  checksum: string;
  sizeBytes: number;
};

export type InvoiceHandoverResult = {
  handoverId: number;
  documentId: number;
  projectId: number | null;
  createdHandover: boolean;
  createdDocument: boolean;
};

function nextOrder(handoverId: number): number {
  return getDb()
    .select({ sortOrder: handoverItems.sortOrder })
    .from(handoverItems)
    .where(eq(handoverItems.handoverId, handoverId))
    .all()
    .reduce((max, row) => Math.max(max, row.sortOrder), 0) + 1;
}

function addEvent(handoverId: number, type: string, detail: Record<string, unknown>): void {
  getDb()
    .insert(handoverEvents)
    .values({
      handoverId,
      at: new Date().toISOString(),
      type,
      actor: "desk",
      fromStatus: "",
      toStatus: "",
      detailJson: JSON.stringify(detail),
    })
    .run();
}

/** The invoice's lines can point at one project through their time entries. */
function deriveProjectId(loaded: Loaded): number | null {
  const entryIds = loaded.lines
    .map((line) => line.timeEntryId)
    .filter((id): id is number => id !== null);
  if (entryIds.length === 0) return null;
  const rows = getDb()
    .select({ projectId: timeEntries.projectId })
    .from(timeEntries)
    .where(and(inArray(timeEntries.id, entryIds), eq(timeEntries.companyId, loaded.company.id), isNull(timeEntries.deletedAt)))
    .all();
  const projectIds = [...new Set(rows.map((row) => row.projectId).filter((id): id is number => id !== null))];
  return projectIds.length === 1 ? projectIds[0] : null;
}

/**
 * Ensures the printable invoice exists as a document. It is idempotent and
 * regenerates the file when a draft invoice gets its final number.
 */
export async function ensureInvoiceDocument(loaded: Loaded): Promise<InvoiceDocumentResult> {
  const db = getDb();
  const title = invoicePdfTitle(loaded.invoice.number, loaded.invoice.id);
  const fileName = invoicePdfFilename(loaded.invoice.number, loaded.invoice.id);
  const existing = db
    .select()
    .from(documents)
    .where(and(eq(documents.companyId, loaded.company.id), eq(documents.sourceInvoiceId, loaded.invoice.id)))
    .get();

  if (existing && existing.title === title && existing.fileName === fileName) {
    try {
      const bytes = fs.readFileSync(storedFilePath(existing.storedName));
      if (existing.deletedAt) {
        db.update(documents).set({ deletedAt: null }).where(eq(documents.id, existing.id)).run();
      }
      return { documentId: existing.id, created: false, checksum: sha256Hex(bytes), sizeBytes: bytes.length };
    } catch {
      // The file is gone; regenerate it below.
    }
  }

  const pdf = Buffer.from(await invoicePdf(loaded));
  const saved = saveBytes(pdf, fileName, "application/pdf");
  const now = new Date().toISOString();
  if (existing) {
    db.update(documents)
      .set({
        title,
        category: "invoice",
        fileName: saved.fileName,
        storedName: saved.storedName,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        notes: `Generierte Rechnung ${loaded.invoice.number ?? `#${loaded.invoice.id}`}`,
        uploadedAt: now,
        deletedAt: null,
      })
      .where(eq(documents.id, existing.id))
      .run();
    if (existing.storedName !== saved.storedName) removeUpload(existing.storedName);
    return { documentId: existing.id, created: false, checksum: sha256Hex(pdf), sizeBytes: pdf.length };
  }

  const documentId = Number(
    db.insert(documents)
      .values({
        companyId: loaded.company.id,
        title,
        category: "invoice",
        fileName: saved.fileName,
        storedName: saved.storedName,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        notes: `Generierte Rechnung ${loaded.invoice.number ?? `#${loaded.invoice.id}`}`,
        uploadedAt: now,
        sourceInvoiceId: loaded.invoice.id,
      })
      .run().lastInsertRowid,
  );
  return { documentId, created: true, checksum: sha256Hex(pdf), sizeBytes: pdf.length };
}

function findDraftHandoverWithInvoice(invoiceId: number, companyId: number) {
  const row = getDb()
    .select({ handoverId: handoverItems.handoverId })
    .from(handoverItems)
    .innerJoin(handovers, eq(handovers.id, handoverItems.handoverId))
    .where(and(
      eq(handoverItems.kind, "invoice"),
      eq(handoverItems.refId, invoiceId),
      eq(handovers.companyId, companyId),
      inArray(handovers.status, ["active", "paused"]),
      isNull(handovers.deletedAt),
    ))
    .orderBy(desc(handovers.id))
    .get();
  return row ? getDb().select().from(handovers).where(eq(handovers.id, row.handoverId)).get() : undefined;
}

function findDraftHandoverForCustomer(companyId: number, customerId: number, projectId: number | null) {
  const conditions = [
    eq(handovers.companyId, companyId),
    eq(handovers.customerId, customerId),
    inArray(handovers.status, ["active", "paused"]),
    isNull(handovers.deletedAt),
  ];
  conditions.push(projectId === null ? isNull(handovers.projectId) : eq(handovers.projectId, projectId));
  return getDb().select().from(handovers).where(and(...conditions)).orderBy(desc(handovers.id)).get();
}

function createInvoiceHandover(loaded: Loaded, projectId: number | null): number {
  const db = getDb();
  const now = new Date().toISOString();
  const project = projectId === null ? null : db.select().from(projects).where(eq(projects.id, projectId)).get();
  const title = project ? `Übergabe ${project.name}` : `Übergabe ${loaded.customer.name}`;
  const handoverId = Number(
    db.insert(handovers)
      .values({
        companyId: loaded.company.id,
        projectId,
        customerId: loaded.invoice.customerId,
        title,
        recipient: loaded.customer.name,
        recipientEmail: loaded.customer.email,
        note: "Automatisch aus gestellten Rechnungen.",
        status: "active",
        origin: "invoice",
        createdAt: now,
        updatedAt: now,
      })
      .run().lastInsertRowid,
  );
  if (project) {
    db.insert(handoverProjects).values({ handoverId, projectId: project.id, sortOrder: 0 }).run();
    db.insert(handoverItems).values({
      handoverId,
      kind: "project",
      refId: project.id,
      projectId: project.id,
      label: project.name,
      detail: "Project",
      included: true,
      sortOrder: 0,
      createdAt: now,
    }).run();
    const projectTasks = db
      .select()
      .from(tasks)
      .where(and(eq(tasks.companyId, loaded.company.id), eq(tasks.projectId, project.id), isNull(tasks.deletedAt)))
      .all();
    projectTasks.forEach((task, index) => {
      db.insert(handoverItems).values({
        handoverId,
        kind: "task",
        refId: task.id,
        projectId: project.id,
        label: task.title,
        detail: task.deliverable ? "deliverable" : task.status,
        included: true,
        sortOrder: index + 1,
        createdAt: now,
      }).run();
    });
  }
  addEvent(handoverId, "created", { origin: "invoice", invoiceId: loaded.invoice.id });
  return handoverId;
}

/**
 * Adds a finalized invoice and its generated PDF to a draft handover. It
 * reuses a draft handover that already carries the invoice, then a draft for
 * the same customer/project, and only then opens a new one. Running it again
 * changes nothing.
 */
export async function ensureInvoiceHandover(invoiceId: number): Promise<InvoiceHandoverResult> {
  const loaded = loadInvoice(invoiceId);
  if (!loaded) throw new Error("Invoice not found.");
  if (loaded.invoice.status === "draft" || loaded.invoice.status === "void") {
    throw new Error("Only an issued invoice can be added to a handover.");
  }
  const db = getDb();
  const projectId = deriveProjectId(loaded);
  let createdHandover = false;
  let handover = findDraftHandoverWithInvoice(invoiceId, loaded.company.id);
  if (!handover) handover = findDraftHandoverForCustomer(loaded.company.id, loaded.invoice.customerId, projectId);
  if (!handover) {
    const handoverId = createInvoiceHandover(loaded, projectId);
    handover = db.select().from(handovers).where(eq(handovers.id, handoverId)).get();
    createdHandover = true;
  }
  if (!handover) throw new Error("The handover could not be created.");

  const now = new Date().toISOString();
  const number = loaded.invoice.number ?? `#${loaded.invoice.id}`;
  const invoiceItem = db
    .select()
    .from(handoverItems)
    .where(and(eq(handoverItems.handoverId, handover.id), eq(handoverItems.kind, "invoice"), eq(handoverItems.refId, invoiceId)))
    .get();
  if (!invoiceItem) {
    db.insert(handoverItems).values({
      handoverId: handover.id,
      kind: "invoice",
      refId: invoiceId,
      projectId,
      label: number,
      detail: loaded.invoice.status,
      included: true,
      sortOrder: nextOrder(handover.id),
      createdAt: now,
    }).run();
  } else if (invoiceItem.detail !== loaded.invoice.status || invoiceItem.label !== number) {
    db.update(handoverItems).set({ label: number, detail: loaded.invoice.status }).where(eq(handoverItems.id, invoiceItem.id)).run();
  }

  const document = await ensureInvoiceDocument(loaded);
  const documentItem = db
    .select()
    .from(handoverItems)
    .where(and(eq(handoverItems.handoverId, handover.id), eq(handoverItems.kind, "document"), eq(handoverItems.refId, document.documentId)))
    .get();
  if (!documentItem) {
    db.insert(handoverItems).values({
      handoverId: handover.id,
      kind: "document",
      refId: document.documentId,
      projectId,
      label: invoicePdfTitle(loaded.invoice.number, loaded.invoice.id),
      detail: "PDF · invoice",
      checksum: document.checksum,
      included: true,
      sortOrder: nextOrder(handover.id),
      createdAt: now,
    }).run();
  } else if (documentItem.checksum !== document.checksum || documentItem.label !== invoicePdfTitle(loaded.invoice.number, loaded.invoice.id)) {
    db.update(handoverItems)
      .set({ checksum: document.checksum, label: invoicePdfTitle(loaded.invoice.number, loaded.invoice.id) })
      .where(eq(handoverItems.id, documentItem.id))
      .run();
  }

  db.update(handovers).set({ updatedAt: now }).where(eq(handovers.id, handover.id)).run();
  if (!createdHandover) {
    addEvent(handover.id, "invoice", { invoiceId, documentId: document.documentId, createdDocument: document.created });
  }
  return {
    handoverId: handover.id,
    documentId: document.documentId,
    projectId,
    createdHandover,
    createdDocument: document.created,
  };
}
