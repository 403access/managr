import "server-only";
import fs from "fs";
import path from "path";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { customers, documents, handoverEvents, handoverItems, handovers, projects, tasks, vaultEntries } from "@/db/schema";
import { handoversDir } from "@/db/paths";
import { PROJECT_STATUSES } from "@/domain/projects";
import {
  HANDOVER_PACKAGE_FORMAT,
  HANDOVER_PACKAGE_VERSION,
  handoverCounts,
  handoverDossierName,
  handoverFileName,
  handoverManifest,
  passphraseProblem,
  type HandoverCredentialSnapshot,
  type HandoverDocumentSnapshot,
  type HandoverEnvelope,
  type HandoverInvoiceSnapshot,
  type HandoverNoteSnapshot,
  type HandoverManifest,
  type HandoverPayload,
  type HandoverTaskSnapshot,
} from "@/domain/handover";
import { credentialHint } from "@/domain/vault";
import { loadCompany, loadHandover, loadInvoice, listHandoverItems } from "./queries";
import { decryptLocal, encryptLocal, envelopeFromFile, openEnvelope, sealEnvelope, sha256Hex } from "./crypto";
import { removeUpload, saveBytes, storedFilePath } from "./files";
import { ensureInvoiceDocument } from "./invoice-handover";

const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
const DOCUMENT_CATEGORIES = ["corporate", "tax", "invoice", "employment", "insurance", "other"] as const;

const TASK_AREAS = ["general", "growth", "revenue", "product", "team", "operations", "compliance"] as const;
const TASK_TYPES = ["development", "design", "planning", "research", "documentation", "meeting", "communication", "admin", "other"] as const;
const TASK_STATUSES = ["open", "doing", "done"] as const;

function allowed<T extends string>(value: string, values: readonly T[], fallback: T): T {
  return values.find((item) => item === value) ?? fallback;
}

function packagePath(name: string): string {
  if (!name || !/^[\w.-]+$/.test(name)) throw new Error("The handover package name is not safe.");
  const root = path.resolve(handoversDir());
  const full = path.resolve(root, name);
  if (full !== path.join(root, name)) throw new Error("The handover package name is not safe.");
  return full;
}

function writePackageFile(name: string, bytes: Buffer): void {
  fs.mkdirSync(handoversDir(), { recursive: true });
  const target = packagePath(name);
  fs.writeFileSync(target, bytes);
}

function addEvent(
  handoverId: number,
  type: string,
  fromStatus: string,
  toStatus: string,
  detail: Record<string, unknown> = {},
  payloadHash = "",
  actor = "desk",
): void {
  getDb()
    .insert(handoverEvents)
    .values({
      handoverId,
      at: new Date().toISOString(),
      type,
      actor,
      fromStatus,
      toStatus,
      detailJson: JSON.stringify(detail),
      payloadHash,
    })
    .run();
}

export type HandoverScope = {
  labels: string[];
  tasks: HandoverTaskSnapshot[];
  invoices: HandoverInvoiceSnapshot[];
  documents: HandoverDocumentSnapshot[];
  credentials: HandoverCredentialSnapshot[];
  notes: HandoverNoteSnapshot[];
  documentBytes: number;
  counts: ReturnType<typeof handoverCounts>;
};

/**
 * Reads the live rows behind a draft. A sealed package gets a snapshot, so a
 * later edit or a soft delete cannot rewrite what was handed over.
 */
export async function collectHandoverScope(handoverId: number): Promise<HandoverScope> {
  const handover = loadHandover(handoverId);
  if (!handover) throw new Error("Handover not found.");
  const company = loadCompany();
  if (handover.companyId !== company.id) throw new Error("Handover not found.");
  const items = listHandoverItems(handoverId).filter((item) => item.included);
  const selectedDocumentIds = new Set(
    items.filter((item) => item.kind === "document" && item.refId !== null).map((item) => item.refId!),
  );
  const db = getDb();
  const labels: string[] = [];
  const taskRows: HandoverTaskSnapshot[] = [];
  const invoiceRows: HandoverInvoiceSnapshot[] = [];
  const documentRows: HandoverDocumentSnapshot[] = [];
  const credentialRows: HandoverCredentialSnapshot[] = [];
  const noteRows: HandoverNoteSnapshot[] = [];
  let documentBytes = 0;

  for (const item of items) {
    if (item.kind === "project") {
      labels.push(`Project: ${item.label}`);
      continue;
    }
    if (item.kind === "task") {
      const row = item.refId === null ? null : db.select().from(tasks).where(and(eq(tasks.id, item.refId), eq(tasks.companyId, company.id), isNull(tasks.deletedAt))).get();
      if (!row) continue;
      taskRows.push({
        title: row.title,
        notes: row.notes,
        status: row.status,
        area: row.area,
        taskType: row.taskType,
        deliverable: row.deliverable,
        dueDate: row.dueDate,
        completedAt: row.completedAt,
      });
      labels.push(`${row.deliverable ? "Deliverable" : "Task"}: ${row.title}`);
      continue;
    }
    if (item.kind === "invoice") {
      if (item.refId === null) {
        const stored = readStoredInvoice(item.payloadJson);
        if (stored) {
          invoiceRows.push(stored);
          labels.push(`Invoice: ${stored.number}`);
        }
        continue;
      }
      const invoice = loadInvoice(item.refId);
      if (!invoice || invoice.invoice.companyId !== company.id) continue;
      const number = invoice.invoice.number ?? `#${invoice.invoice.id}`;
      invoiceRows.push({
        number,
        status: invoice.invoice.status,
        issueDate: invoice.invoice.issueDate,
        serviceDate: invoice.invoice.serviceDate,
        dueDate: invoice.invoice.dueDate,
        customerName: invoice.customer.name,
        notes: invoice.invoice.notes,
        netCents: invoice.netCents,
        vatCents: invoice.vatCents,
        grossCents: invoice.grossCents,
        lines: invoice.lines.map((line) => ({
          description: line.description,
          quantityMilli: line.quantityMilli,
          unitNetCents: line.unitNetCents,
          vatBps: line.vatBps,
          netCents: line.netCents,
        })),
      });
      labels.push(`Invoice: ${number}`);
      // The generated invoice is a document too. It is stored once, at issue
      // time or by the backfill, and the package carries that same file.
      const invoiceDocument = await ensureInvoiceDocument(invoice);
      if (!selectedDocumentIds.has(invoiceDocument.documentId)) {
        const document = db.select().from(documents).where(eq(documents.id, invoiceDocument.documentId)).get();
        if (document) {
          const bytes = fs.readFileSync(storedFilePath(document.storedName));
          documentRows.push({
            title: document.title,
            category: document.category,
            fileName: document.fileName,
            mimeType: document.mimeType,
            notes: document.notes,
            sha256: invoiceDocument.checksum,
            dataBase64: bytes.toString("base64"),
            generated: true,
            sourceDocumentId: document.id,
          });
          documentBytes += bytes.length;
          labels.push(`Document: ${document.title}`);
          selectedDocumentIds.add(document.id);
        }
      }
      continue;
    }
    if (item.kind === "document") {
      if (item.refId === null) continue;
      const row = db.select().from(documents).where(and(eq(documents.id, item.refId), eq(documents.companyId, company.id), isNull(documents.deletedAt))).get();
      if (!row) continue;
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(storedFilePath(row.storedName));
      } catch {
        throw new Error(`The document "${row.title}" is missing from data/uploads.`);
      }
      const checksum = sha256Hex(bytes);
      documentRows.push({
        title: row.title,
        category: row.category,
        fileName: row.fileName,
        mimeType: row.mimeType,
        notes: row.notes,
        sha256: checksum,
        dataBase64: bytes.toString("base64"),
      });
      documentBytes += bytes.length;
      labels.push(`Document: ${row.title}`);
      continue;
    }
    if (item.kind === "credential") {
      if (item.refId === null) continue;
      const row = db.select().from(vaultEntries).where(and(eq(vaultEntries.id, item.refId), eq(vaultEntries.companyId, company.id), isNull(vaultEntries.deletedAt))).get();
      if (!row) continue;
      credentialRows.push({
        label: row.label,
        username: row.username,
        secret: decryptLocal(row.secretCiphertext),
        url: row.url,
        notes: row.notes,
      });
      labels.push(`Credential: ${row.label}`);
      continue;
    }
    if (item.kind === "note") {
      noteRows.push({ title: item.label, body: item.body });
      labels.push(`Note: ${item.label}`);
    }
  }

  return {
    labels,
    tasks: taskRows,
    invoices: invoiceRows,
    documents: documentRows,
    credentials: credentialRows,
    notes: noteRows,
    documentBytes,
    counts: {
      tasks: taskRows.length,
      deliverables: taskRows.filter((task) => task.deliverable).length,
      invoices: invoiceRows.length,
      documents: documentRows.length,
      credentials: credentialRows.length,
      notes: noteRows.length,
    },
  };
}

function readStoredInvoice(payloadJson: string): HandoverInvoiceSnapshot | null {
  try {
    const value = JSON.parse(payloadJson) as HandoverInvoiceSnapshot;
    return typeof value?.number === "string" && Array.isArray(value?.lines) ? value : null;
  } catch {
    return null;
  }
}

export async function buildHandoverPayload(handoverId: number): Promise<HandoverPayload> {
  const handover = loadHandover(handoverId);
  if (!handover) throw new Error("Handover not found.");
  const company = loadCompany();
  if (handover.companyId !== company.id) throw new Error("Handover not found.");
  const db = getDb();
  const project = handover.projectId === null ? null : db.select().from(projects).where(eq(projects.id, handover.projectId)).get();
  const customer = project?.customerId == null
    ? null
    : db.select().from(customers).where(eq(customers.id, project.customerId)).get();
  const scope = await collectHandoverScope(handoverId);
  const customerName = customer?.name ?? "";
  const summary = handoverManifest({
    project: project?.name ?? handover.title,
    counts: scope.counts,
    labels: scope.labels,
    documentBytes: scope.documentBytes,
  });
  return {
    format: HANDOVER_PACKAGE_FORMAT,
    version: HANDOVER_PACKAGE_VERSION,
    createdAt: new Date().toISOString(),
    handover: {
      title: handover.title,
      recipient: handover.recipient,
      recipientEmail: handover.recipientEmail,
      note: handover.note,
      expiresOn: handover.expiresOn,
    },
    source: {
      companyName: company.legalName,
      companyLegalForm: company.legalForm,
      projectName: project?.name ?? "",
      projectCustomer: customerName,
      projectNotes: project?.notes ?? "",
      projectStartedOn: project?.startedOn ?? handover.createdAt.slice(0, 10),
      projectEndedOn: project?.endedOn ?? null,
      projectStatus: project?.status ?? "active",
    },
    summary,
    tasks: scope.tasks,
    invoices: scope.invoices,
    documents: scope.documents,
    credentials: scope.credentials,
    notes: scope.notes,
  };
}

export type SealedHandover = {
  status: "sealed";
  fileName: string;
  dossierName: string;
  sha256: string;
  sizeBytes: number;
  counts: ReturnType<typeof handoverCounts>;
};

/** Encrypts the snapshot with the passphrase and records the immutable package. */
export async function sealHandover(handoverId: number, passphrase: string): Promise<SealedHandover> {
  const handover = loadHandover(handoverId);
  if (!handover) throw new Error("Handover not found.");
  if (handover.status !== "draft") throw new Error("Only a draft handover can be sealed.");
  const problem = passphraseProblem(passphrase);
  if (problem) throw new Error(problem);
  const payload = await buildHandoverPayload(handoverId);
  if (payload.tasks.length + payload.invoices.length + payload.documents.length + payload.credentials.length + payload.notes.length === 0) {
    throw new Error("Choose at least one task, invoice, document, credential, or note before sealing.");
  }
  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json, "utf8") > MAX_PAYLOAD_BYTES) throw new Error("The handover is larger than 64 MB. Split it into smaller handovers.");
  const envelope = sealEnvelope(json, passphrase);
  const packageText = JSON.stringify(envelope, null, 2);
  const bytes = Buffer.from(packageText, "utf8");
  const fileName = handoverFileName(handover.title, handover.id);
  const dossierName = handoverDossierName(handover.title, handover.id);
  writePackageFile(fileName, bytes);
  writePackageFile(dossierName, Buffer.from(renderHandoverDossier(envelope), "utf8"));
  const hash = sha256Hex(bytes);
  const now = new Date().toISOString();
  getDb()
    .update(handovers)
    .set({
      status: "sealed",
      sealedAt: now,
      updatedAt: now,
      packageFileName: fileName,
      packageHtmlName: dossierName,
      packageSha256: hash,
      packageSizeBytes: bytes.length,
      manifestJson: JSON.stringify(payload.summary),
    })
    .where(eq(handovers.id, handoverId))
    .run();
  // Show the generated invoice PDFs in the sealed scope as well. They are
  // package artifacts, not rows in the source documents table.
  const generatedDocuments = payload.documents.filter((document) => document.generated);
  if (generatedDocuments.length > 0) {
    const maxOrder = getDb()
      .select({ sortOrder: handoverItems.sortOrder })
      .from(handoverItems)
      .where(eq(handoverItems.handoverId, handoverId))
      .all()
      .reduce((max, row) => Math.max(max, row.sortOrder), 0);
    generatedDocuments.forEach((document, index) => {
      getDb().insert(handoverItems).values({
        handoverId,
        kind: "document",
        refId: document.sourceDocumentId ?? null,
        label: document.title,
        detail: "PDF · generated",
        checksum: document.sha256,
        included: true,
        sortOrder: maxOrder + 1 + index,
        createdAt: now,
      }).run();
    });
  }
  addEvent(handoverId, "sealed", "draft", "sealed", { counts: payload.summary.counts, sizeBytes: bytes.length }, hash);
  return { status: "sealed", fileName, dossierName, sha256: hash, sizeBytes: bytes.length, counts: payload.summary.counts };
}

export function readSealedPackage(
  handover: { packageFileName: string; packageHtmlName: string },
  kind: "package" | "dossier",
): { fileName: string; bytes: Buffer; html: boolean } {
  if (kind === "package" && handover.packageFileName) {
    return { fileName: handover.packageFileName, bytes: fs.readFileSync(packagePath(handover.packageFileName)), html: false };
  }
  if (kind === "dossier" && handover.packageHtmlName) {
    return { fileName: handover.packageHtmlName, bytes: fs.readFileSync(packagePath(handover.packageHtmlName)), html: true };
  }
  throw new Error("This handover has no package yet.");
}

export function recordHandoverDownload(handoverId: number, kind: "package" | "dossier", hash: string): void {
  addEvent(handoverId, "downloaded", "", "", { kind }, hash);
}

export type ImportResult = {
  handoverId: number;
  projectId: number;
  counts: ReturnType<typeof handoverCounts>;
  title: string;
};

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function assertPayload(value: unknown): HandoverPayload {
  if (!value || typeof value !== "object") throw new Error("The handover payload is empty.");
  const payload = value as Partial<HandoverPayload>;
  if (payload.format !== HANDOVER_PACKAGE_FORMAT || payload.version !== HANDOVER_PACKAGE_VERSION) {
    throw new Error("This handover package version is not supported.");
  }
  if (!payload.handover || typeof payload.handover.title !== "string") throw new Error("The handover package has no title.");
  if (!payload.source || typeof payload.source.projectName !== "string") throw new Error("The handover package has no project.");
  for (const key of ["tasks", "invoices", "documents", "credentials", "notes"] as const) {
    if (!Array.isArray(payload[key])) throw new Error("The handover package is incomplete.");
  }
  if (payload.documents!.length > 200) throw new Error("The handover package carries too many documents.");
  return payload as HandoverPayload;
}

/**
 * Imports a package into the active company as a new project. Invoices are
 * evidence only: they never enter the invoice register or the journal, so a
 * received handover cannot rewrite another company's books.
 */
export function importHandoverPackage(text: string, passphrase: string): ImportResult {
  const envelope = envelopeFromFile(text);
  const db = getDb();
  const company = loadCompany();
  const sourceRef = sha256Hex(envelope.data);
  const existing = db
    .select({ id: handovers.id })
    .from(handovers)
    .where(and(eq(handovers.companyId, company.id), eq(handovers.sourceRef, sourceRef)))
    .get();
  if (existing) throw new Error("This handover package was already imported.");
  const payload = assertPayload(JSON.parse(openEnvelope(envelope, passphrase)));
  const sourceProjectName = clean(payload.source.projectName, 200);
  const sourceCompany = clean(payload.source.companyName, 200);
  const sourceCustomer = clean(payload.source.projectCustomer, 200);
  const sourceNotes = clean(payload.source.projectNotes, 20_000);
  const projectName = (sourceProjectName || clean(payload.handover.title, 200)).trim() || "Handover";
  const startedOn = /^\d{4}-\d{2}-\d{2}$/.test(payload.source.projectStartedOn) ? payload.source.projectStartedOn : new Date().toISOString().slice(0, 10);
  const endedOn = payload.source.projectEndedOn && /^\d{4}-\d{2}-\d{2}$/.test(payload.source.projectEndedOn) ? payload.source.projectEndedOn : null;
  const rawSummary: unknown = payload.summary;
  const safeSummary: HandoverManifest =
    rawSummary &&
    typeof rawSummary === "object" &&
    !Array.isArray(rawSummary) &&
    "counts" in rawSummary &&
    typeof (rawSummary as { counts?: unknown }).counts === "object"
      ? (rawSummary as HandoverManifest)
      : {
          project: projectName,
          counts: { tasks: 0, deliverables: 0, invoices: 0, documents: 0, credentials: 0, notes: 0 },
          labels: [],
          documentBytes: 0,
        };
  const now = new Date().toISOString();
  const stored: string[] = [];
  try {
    const documentRows = payload.documents.map((document) => {
      const bytes = Buffer.from(document.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("A document in the handover is empty.");
      const saved = saveBytes(bytes, clean(document.fileName, 120) || clean(document.title, 120) || "document", clean(document.mimeType, 200));
      stored.push(saved.storedName);
      return { document, saved };
    });

    const result = db.transaction((tx) => {
      const projectId = Number(
        tx
          .insert(projects)
          .values({
            companyId: company.id,
            customerId: null,
            name: projectName,
            status: allowed(payload.source.projectStatus, PROJECT_STATUSES, "active"),
            startedOn,
            endedOn,
            notes: [
              sourceNotes,
              `Handover from ${sourceCompany || "another desk"}${sourceCustomer ? ` for ${sourceCustomer}` : ""}.`,
            ].filter(Boolean).join("\n\n").slice(0, 20_000),
            hourlyRateCents: null,
          })
          .run().lastInsertRowid,
      );

      const taskIdByIndex: number[] = [];
      for (const task of payload.tasks.slice(0, 500)) {
        const status = allowed(task.status, TASK_STATUSES, "open");
        taskIdByIndex.push(
          Number(
            tx
              .insert(tasks)
              .values({
                companyId: company.id,
                projectId,
                title: clean(task.title, 500) || "Task",
                notes: clean(task.notes, 20_000),
                dueDate: task.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) ? task.dueDate : null,
                status,
                area: allowed(task.area, TASK_AREAS, "general"),
                taskType: allowed(task.taskType, TASK_TYPES, "other"),
                deliverable: task.deliverable === true,
                completedAt: status === "done" ? (task.completedAt ?? now) : null,
              })
              .run().lastInsertRowid,
          ),
        );
      }

      const handoverId = Number(
        tx
          .insert(handovers)
          .values({
            companyId: company.id,
            projectId,
            title: clean(payload.handover.title, 200) || projectName,
            recipient: clean(payload.handover.recipient, 200),
            recipientEmail: clean(payload.handover.recipientEmail, 200),
            note: clean(payload.handover.note, 20_000),
            status: "accepted",
            expiresOn: typeof payload.handover.expiresOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.handover.expiresOn) ? payload.handover.expiresOn : null,
            packageFileName: "",
            packageHtmlName: "",
            packageSha256: sha256Hex(text),
            packageSizeBytes: Buffer.byteLength(text, "utf8"),
            manifestJson: JSON.stringify(safeSummary),
            sourceRef,
            sourceCompany,
            sealedAt: payload.createdAt,
            acceptedAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .run().lastInsertRowid,
      );

      let order = 0;
      tx.insert(handoverItems).values({
        handoverId,
        kind: "project",
        refId: projectId,
        label: projectName,
        detail: sourceCustomer,
        included: true,
        sortOrder: order++,
        createdAt: now,
      }).run();

      payload.tasks.forEach((task, index) => {
        const taskId = taskIdByIndex[index];
        if (!taskId) return;
        tx.insert(handoverItems).values({
          handoverId,
          kind: "task",
          refId: taskId,
          label: clean(task.title, 500) || "Task",
          detail: task.deliverable ? "deliverable" : allowed(task.status, TASK_STATUSES, "open"),
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      });

      for (const invoice of payload.invoices.slice(0, 500)) {
        tx.insert(handoverItems).values({
          handoverId,
          kind: "invoice",
          refId: null,
          label: clean(invoice.number, 100) || "Invoice",
          detail: clean(invoice.customerName, 200),
          payloadJson: JSON.stringify(invoice),
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      }

      for (const { document, saved } of documentRows) {
        const documentId = Number(
          tx
            .insert(documents)
            .values({
              companyId: company.id,
              title: clean(document.title, 200) || saved.fileName,
              category: allowed(document.category, DOCUMENT_CATEGORIES, "other"),
              fileName: saved.fileName,
              storedName: saved.storedName,
              mimeType: saved.mimeType,
              sizeBytes: saved.sizeBytes,
              notes: clean(document.notes, 20_000),
              uploadedAt: now,
            })
            .run().lastInsertRowid,
        );
        tx.insert(handoverItems).values({
          handoverId,
          kind: "document",
          refId: documentId,
          label: clean(document.title, 200) || saved.fileName,
          detail: `${Math.ceil(saved.sizeBytes / 1024)} KB`,
          checksum: document.sha256,
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      }

      for (const credential of payload.credentials.slice(0, 500)) {
        const secret = typeof credential.secret === "string" ? credential.secret.slice(0, 10_000) : "";
        if (!secret.trim()) continue;
        const safeUrl = /^https?:\/\//i.test(credential.url) ? credential.url.slice(0, 1000) : "";
        const credentialId = Number(
          tx
            .insert(vaultEntries)
            .values({
              companyId: company.id,
              projectId,
              label: clean(credential.label, 120) || "Credential",
              username: clean(credential.username, 500),
              secretCiphertext: encryptLocal(secret),
              secretHint: credentialHint(secret),
              url: safeUrl,
              notes: clean(credential.notes, 20_000),
              createdAt: now,
              updatedAt: now,
            })
            .run().lastInsertRowid,
        );
        tx.insert(handoverItems).values({
          handoverId,
          kind: "credential",
          refId: credentialId,
          label: clean(credential.label, 120) || "Credential",
          detail: clean(credential.username, 500),
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      }

      for (const note of payload.notes.slice(0, 200)) {
        tx.insert(handoverItems).values({
          handoverId,
          kind: "note",
          refId: null,
          label: clean(note.title, 200) || "Note",
          body: clean(note.body, 100_000),
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      }

      tx.insert(handoverEvents).values({
        handoverId,
        at: now,
        type: "imported",
        actor: "desk",
        fromStatus: "",
        toStatus: "accepted",
        detailJson: JSON.stringify({ counts: safeSummary.counts, source: sourceCompany }),
        payloadHash: sha256Hex(text),
      }).run();

      return { handoverId, projectId, title: clean(payload.handover.title, 200), counts: safeSummary.counts };
    });
    return result;
  } catch (error) {
    for (const storedName of stored) removeUpload(storedName);
    throw error;
  }
}

/** A single offline HTML file: same envelope, WebCrypto in the browser, no network. */
export function renderHandoverDossier(envelope: HandoverEnvelope): string {
  const embedded = JSON.stringify(envelope);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>managr handover dossier</title>
<style>
:root { color-scheme: light; --ink:#1d2a24; --muted:#66736b; --line:#dfe5e0; --card:#fff; --paper:#f3f5f2; --pine:#1f5c46; --clay:#9b4a34; }
* { box-sizing:border-box; }
body { margin:0; background:var(--paper); color:var(--ink); font:16px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
main { max-width:56rem; margin:0 auto; padding:2rem 1rem 4rem; }
h1 { font-size:1.6rem; margin:0 0 .25rem; }
h2 { font-size:1.35rem; margin:2rem 0 .25rem; }
h3 { font-size:1rem; margin:1.25rem 0 .5rem; }
p { margin:.35rem 0; }
.eyebrow { text-transform:uppercase; letter-spacing:.08em; font-size:.7rem; color:var(--pine); font-weight:700; }
.muted { color:var(--muted); font-size:.85rem; }
.card { background:var(--card); border:1px solid var(--line); border-radius:1rem; padding:1rem; margin-top:1rem; }
form { background:var(--card); border:1px solid var(--line); border-radius:1rem; padding:1.25rem; margin-top:1.5rem; display:grid; gap:.75rem; max-width:28rem; }
label { display:grid; gap:.35rem; font-size:.85rem; font-weight:600; }
input { min-height:2.75rem; border:1px solid var(--line); border-radius:.7rem; padding:0 .75rem; font:inherit; }
button { min-height:2.75rem; border:0; border-radius:999px; background:var(--pine); color:#fff; font:inherit; font-weight:600; padding:0 1.1rem; cursor:pointer; }
.row { display:flex; flex-wrap:wrap; align-items:baseline; gap:.5rem; padding:.6rem 0; border-top:1px solid var(--line); }
.row:first-of-type { border-top:0; }
.row code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; background:#eef1ee; padding:.15rem .4rem; border-radius:.35rem; word-break:break-all; }
.row a { color:var(--pine); font-weight:600; }
.row .danger { color:var(--clay); }
table { width:100%; border-collapse:collapse; font-size:.9rem; }
th, td { text-align:left; padding:.45rem .5rem; border-top:1px solid var(--line); vertical-align:top; }
th { color:var(--muted); font-size:.75rem; text-transform:uppercase; letter-spacing:.04em; }
footer { margin-top:2.5rem; color:var(--muted); font-size:.8rem; border-top:1px solid var(--line); padding-top:1rem; }
[hidden] { display:none !important; }
</style>
</head>
<body>
<main>
<p class="eyebrow">managr handover</p>
<h1>Encrypted handover dossier</h1>
<p class="muted">This file is encrypted. Enter the passphrase you received through a separate channel. Decryption happens in this browser; nothing is sent anywhere.</p>
<form id="open" autocomplete="off">
<label>Passphrase <input id="pass" type="password" required autofocus autocomplete="off"></label>
<button type="submit">Open dossier</button>
</form>
<p id="status" role="status" class="muted"></p>
<section id="content" hidden></section>
<footer>Generated by managr. The package carries a manifest, tasks, invoices, documents, notes, and credentials. Nothing here was transmitted.</footer>
</main>
<script type="application/json" id="managr-package">${embedded}</script>
<script>
(function () {
  var envelope = JSON.parse(document.getElementById('managr-package').textContent);
  var form = document.getElementById('open');
  var status = document.getElementById('status');
  var content = document.getElementById('content');
  function b64(value) {
    var binary = atob(value);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function node(tag, text, className) {
    var value = document.createElement(tag);
    if (text !== undefined && text !== null && text !== '') value.textContent = text;
    if (className) value.className = className;
    return value;
  }
  function money(cents) {
    return (Number(cents || 0) / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  }
  function section(title) {
    var box = node('div', '', 'card');
    box.appendChild(node('h3', title));
    content.appendChild(box);
    return box;
  }
  function row(box, title, detail) {
    var line = node('div', '', 'row');
    line.appendChild(node('strong', title));
    if (detail) line.appendChild(node('span', detail, 'muted'));
    box.appendChild(line);
    return line;
  }
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    status.textContent = 'Opening…';
    try {
      var passphrase = document.getElementById('pass').value.normalize('NFKC');
      var material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
      var key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: b64(envelope.salt), iterations: envelope.iterations, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(envelope.iv) }, key, b64(envelope.data));
      var data = JSON.parse(new TextDecoder().decode(plain));
      render(data);
      form.hidden = true;
      status.textContent = '';
      content.hidden = false;
    } catch (error) {
      status.textContent = 'The passphrase does not open this dossier, or the file was changed.';
    }
  });
  function render(data) {
    content.textContent = '';
    var header = node('header');
    header.appendChild(node('p', 'managr handover', 'eyebrow'));
    header.appendChild(node('h2', data.handover.title));
    header.appendChild(node('p', [data.source.companyName, data.handover.recipient, data.createdAt.slice(0, 10)].filter(Boolean).join(' · '), 'muted'));
    content.appendChild(header);
    if (data.handover.note) content.appendChild(node('p', data.handover.note, 'card'));
    if (data.source.projectName) {
      var project = section('Project');
      row(project, data.source.projectName, data.source.projectCustomer ? 'Customer: ' + data.source.projectCustomer : '');
      if (data.source.projectNotes) project.appendChild(node('p', data.source.projectNotes, 'muted'));
    }
    if (data.tasks.length) {
      var taskBox = section('Tasks and deliverables');
      data.tasks.forEach(function (task) {
        row(taskBox, task.title, (task.deliverable ? 'Deliverable · ' : '') + task.status + (task.dueDate ? ' · due ' + task.dueDate : ''));
        if (task.notes) taskBox.appendChild(node('p', task.notes, 'muted'));
      });
    }
    if (data.invoices.length) {
      var invoiceBox = section('Invoices');
      data.invoices.forEach(function (invoice) {
        row(invoiceBox, invoice.number, invoice.customerName + ' · ' + money(invoice.grossCents));
        var table = node('table');
        var head = node('tr');
        ['Description', 'Qty', 'Unit', 'Net'].forEach(function (label) { head.appendChild(node('th', label)); });
        table.appendChild(head);
        invoice.lines.forEach(function (line) {
          var tr = node('tr');
          tr.appendChild(node('td', line.description));
          tr.appendChild(node('td', String(line.quantityMilli / 1000)));
          tr.appendChild(node('td', money(line.unitNetCents)));
          tr.appendChild(node('td', money(line.netCents)));
          table.appendChild(tr);
        });
        invoiceBox.appendChild(table);
        invoiceBox.appendChild(node('p', 'Net ' + money(invoice.netCents) + ' · VAT ' + money(invoice.vatCents) + ' · Gross ' + money(invoice.grossCents), 'muted'));
      });
    }
    if (data.notes.length) {
      var noteBox = section('Notes');
      data.notes.forEach(function (note) {
        row(noteBox, note.title);
        noteBox.appendChild(node('p', note.body, 'muted'));
      });
    }
    if (data.credentials.length) {
      var credentialBox = section('Credentials');
      credentialBox.appendChild(node('p', 'Treat these as live secrets. Change them after the handover if the recipient should not keep access.', 'muted'));
      data.credentials.forEach(function (credential) {
        var line = row(credentialBox, credential.label, credential.username);
        if (credential.url && /^https?:\\/\\//i.test(credential.url)) {
          var link = node('a', credential.url);
          link.href = credential.url;
          link.rel = 'noreferrer noopener';
          line.appendChild(link);
        }
        var secret = node('code', '••••••••');
        var button = node('button', 'Show');
        button.type = 'button';
        button.addEventListener('click', function () {
          if (secret.dataset.shown === '1') {
            secret.textContent = '••••••••';
            secret.dataset.shown = '0';
            button.textContent = 'Show';
          } else {
            secret.textContent = credential.secret;
            secret.dataset.shown = '1';
            button.textContent = 'Hide';
          }
        });
        line.appendChild(secret);
        line.appendChild(button);
        if (credential.notes) credentialBox.appendChild(node('p', credential.notes, 'muted'));
      });
    }
    if (data.documents.length) {
      var documentBox = section('Documents');
      data.documents.forEach(function (document_) {
        var bytes = b64(document_.dataBase64);
        var blob = new Blob([bytes], { type: document_.mimeType || 'application/octet-stream' });
        var line = node('div', '', 'row');
        var link = node('a', document_.title || document_.fileName);
        link.href = URL.createObjectURL(blob);
        link.download = document_.fileName || 'document';
        line.appendChild(link);
        line.appendChild(node('span', Math.ceil(bytes.length / 1024) + ' KB', 'muted'));
        if (document_.notes) line.appendChild(node('p', document_.notes, 'muted'));
        documentBox.appendChild(line);
      });
    }
    if (data.handover.expiresOn) content.appendChild(node('p', 'This handover expires on ' + data.handover.expiresOn + '.', 'muted'));
  }
})();
</script>
</body>
</html>`;
}
