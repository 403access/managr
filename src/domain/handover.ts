/**
 * A handover is a live collaboration workspace for one customer. It stays
 * editable; the customer portal reads the latest state. A package export is a
 * point-in-time copy, not the source of truth.
 */
export const HANDOVER_STATUSES = ["active", "paused", "completed", "archived"] as const;

export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];

export const HANDOVER_ITEM_KINDS = ["project", "task", "invoice", "document", "credential", "note"] as const;

export type HandoverItemKind = (typeof HANDOVER_ITEM_KINDS)[number];

export const HANDOVER_PACKAGE_FORMAT = "managr-handover";
export const HANDOVER_PACKAGE_VERSION = 1;
export const HANDOVER_PASSPHRASE_MIN_LENGTH = 12;
export const HANDOVER_HTML_MARKER_ID = "managr-package";
export const HANDOVER_PBKDF2_ITERATIONS = 600_000;

export type HandoverCounts = {
  tasks: number;
  deliverables: number;
  invoices: number;
  documents: number;
  credentials: number;
  notes: number;
};

export type HandoverManifest = {
  project: string;
  counts: HandoverCounts;
  labels: string[];
  documentBytes: number;
};

export type HandoverProjectSnapshot = {
  name: string;
  customer: string;
  status: string;
  startedOn: string;
  endedOn: string | null;
  notes: string;
};

export type HandoverUpdateSnapshot = {
  at: string;
  title: string;
  body: string;
  projectName: string;
};

export type HandoverTaskSnapshot = {
  title: string;
  notes: string;
  status: string;
  area: string;
  taskType: string;
  deliverable: boolean;
  dueDate: string | null;
  completedAt: string | null;
  projectName?: string;
};

export type HandoverInvoiceLineSnapshot = {
  description: string;
  quantityMilli: number;
  unitNetCents: number;
  vatBps: number;
  netCents: number;
};

export type HandoverInvoiceSnapshot = {
  number: string;
  status: string;
  issueDate: string;
  serviceDate: string;
  dueDate: string;
  customerName: string;
  notes: string;
  netCents: number;
  vatCents: number;
  grossCents: number;
  lines: HandoverInvoiceLineSnapshot[];
};

export type HandoverDocumentSnapshot = {
  title: string;
  category: string;
  fileName: string;
  mimeType: string;
  notes: string;
  sha256: string;
  dataBase64: string;
  sizeBytes?: number;
  /** A generated invoice PDF, added automatically for every included invoice. */
  generated?: boolean;
  /** The stored document row, when the PDF already exists in the desk. */
  sourceDocumentId?: number;
  /** The project this document belongs to; absent means the overall collaboration. */
  projectName?: string;
};

export type HandoverCredentialSnapshot = {
  label: string;
  username: string;
  secret: string;
  url: string;
  notes: string;
};

export type HandoverNoteSnapshot = {
  title: string;
  body: string;
};

export type HandoverPayload = {
  format: typeof HANDOVER_PACKAGE_FORMAT;
  version: typeof HANDOVER_PACKAGE_VERSION;
  createdAt: string;
  handover: {
    title: string;
    recipient: string;
    recipientEmail: string;
    note: string;
    expiresOn: string | null;
  };
  source: {
    companyName: string;
    companyLegalForm: string;
    projectName: string;
    projectCustomer: string;
    projectNotes: string;
    projectStartedOn: string;
    projectEndedOn: string | null;
    projectStatus: string;
  };
  summary: HandoverManifest;
  /** Optional for packages made by the single-project version. */
  projects?: HandoverProjectSnapshot[];
  updates?: HandoverUpdateSnapshot[];
  tasks: HandoverTaskSnapshot[];
  invoices: HandoverInvoiceSnapshot[];
  documents: HandoverDocumentSnapshot[];
  credentials: HandoverCredentialSnapshot[];
  notes: HandoverNoteSnapshot[];
};

/** The encrypted envelope that is written to disk and embedded in the dossier. */
export type HandoverEnvelope = {
  format: typeof HANDOVER_PACKAGE_FORMAT;
  version: typeof HANDOVER_PACKAGE_VERSION;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  /** AES-256-GCM ciphertext followed by the 16-byte tag, base64. */
  data: string;
};

export function isHandoverStatus(value: string): value is HandoverStatus {
  return (HANDOVER_STATUSES as readonly string[]).includes(value);
}

export function isHandoverItemKind(value: string): value is HandoverItemKind {
  return (HANDOVER_ITEM_KINDS as readonly string[]).includes(value);
}

/** A handover needs a real passphrase, not a short PIN. */
export function passphraseProblem(passphrase: string): string | null {
  if (passphrase.length < HANDOVER_PASSPHRASE_MIN_LENGTH) {
    return `The passphrase needs at least ${HANDOVER_PASSPHRASE_MIN_LENGTH} characters.`;
  }
  if (passphrase.trim().length === 0) return "The passphrase cannot be blank.";
  if (/^(.)\1+$/.test(passphrase)) return "The passphrase cannot repeat one character.";
  const classes = [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[^\p{L}\p{N}]/u].filter((pattern) => pattern.test(passphrase)).length;
  if (classes < 3) return "Use at least three of: lower case, upper case, digit, symbol.";
  return null;
}

const TRANSITIONS: Record<HandoverStatus, HandoverStatus[]> = {
  active: ["paused", "completed", "archived"],
  paused: ["active", "completed", "archived"],
  completed: ["active", "archived"],
  archived: ["active"],
};

export function nextHandoverStatuses(status: HandoverStatus): HandoverStatus[] {
  return TRANSITIONS[status];
}

export function canTransitionHandover(from: HandoverStatus, to: HandoverStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Returns an error sentence, or `null` when the transition is allowed. */
export function handoverTransitionProblem(from: HandoverStatus, to: HandoverStatus): string | null {
  if (from === to) return `The handover is already ${from}.`;
  if (!canTransitionHandover(from, to)) return `A ${from} handover cannot become ${to}.`;
  return null;
}

export function isHandoverEditable(status: HandoverStatus): boolean {
  return status !== "archived";
}

export function emptyHandoverCounts(): HandoverCounts {
  return { tasks: 0, deliverables: 0, invoices: 0, documents: 0, credentials: 0, notes: 0 };
}

export function handoverCounts(items: readonly { kind: string; deliverable?: boolean }[]): HandoverCounts {
  const counts = emptyHandoverCounts();
  for (const item of items) {
    if (item.kind === "task") {
      counts.tasks += 1;
      if (item.deliverable) counts.deliverables += 1;
    } else if (item.kind === "invoice") counts.invoices += 1;
    else if (item.kind === "document") counts.documents += 1;
    else if (item.kind === "credential") counts.credentials += 1;
    else if (item.kind === "note") counts.notes += 1;
  }
  return counts;
}

export function handoverTotalItems(counts: HandoverCounts): number {
  return counts.tasks + counts.invoices + counts.documents + counts.credentials + counts.notes;
}

export function handoverManifest(input: {
  project: string;
  counts: HandoverCounts;
  labels: readonly string[];
  documentBytes: number;
}): HandoverManifest {
  return {
    project: input.project,
    counts: input.counts,
    labels: input.labels.slice(0, 200),
    documentBytes: Math.max(0, Math.round(input.documentBytes)),
  };
}

/** A download name that is safe on every operating system and hides the content. */
export function handoverFileBase(title: string, id: number): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `handover-${slug || "package"}-${id}`;
}

export function handoverFileName(title: string, id: number): string {
  return `${handoverFileBase(title, id)}.managr-handover`;
}

export function handoverDossierName(title: string, id: number): string {
  return `${handoverFileBase(title, id)}.html`;
}

export function isHandoverEnvelope(value: unknown): value is HandoverEnvelope {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    row.format === HANDOVER_PACKAGE_FORMAT &&
    row.version === HANDOVER_PACKAGE_VERSION &&
    row.kdf === "PBKDF2-SHA256" &&
    typeof row.iterations === "number" &&
    typeof row.salt === "string" &&
    typeof row.iv === "string" &&
    typeof row.data === "string"
  );
}

/** The dossier uses the same envelope; this finds it without executing the page. */
export function envelopeFromHtml(html: string): unknown {
  const marker = `<script type="application/json" id="${HANDOVER_HTML_MARKER_ID}">`;
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const bodyStart = start + marker.length;
  const end = html.indexOf("</script>", bodyStart);
  if (end < 0) return null;
  try {
    return JSON.parse(html.slice(bodyStart, end));
  } catch {
    return null;
  }
}
