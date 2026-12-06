"use server";

import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { getDb } from "@/db/client";
import {
  absences,
  appSettings,
  bankConnections,
  companies,
  complianceItems,
  contacts,
  customers,
  customDeadlines,
  directorContracts,
  documents,
  employees,
  founderHealth,
  handoverEvents,
  handoverItems,
  handoverProjects,
  handoverUpdates,
  handovers,
  invoiceLines,
  invoiceTemplates,
  invoices,
  journalEntries,
  milestoneCompanies,
  milestones,
  obligationStates,
  payments,
  policies,
  projects,
  reserveMovements,
  resolutions,
  salaryPeriods,
  shareholderLoanMovements,
  shareholderLoans,
  shareholders,
  tasks,
  timeEntries,
  timeEntryActivities,
  vaultEntries,
} from "@/db/schema";
import { ACCOUNTS, CHART, type DraftLine } from "@/domain/accounts";
import {
  HANDOVER_STATUSES,
  handoverTransitionProblem,
  isHandoverEditable,
  isHandoverStatus,
  passphraseProblem,
  type HandoverStatus,
} from "@/domain/handover";
import { credentialHint, credentialProblem, credentialUrlProblem } from "@/domain/vault";
import { TASK_TYPES } from "@/domain/analytics";
import { formatDate, nextDueDate, todayIso, type Recurrence } from "@/domain/calendar";
import { DEFAULT_LEGAL_FORM, isCorporation, isLegalForm } from "@/domain/company";
import { lookupBankByCode } from "@/domain/bank-codes";
import { DEFAULT_CUSTOMER_KIND, isCustomerKind, normalizeCustomerKind } from "@/domain/customers";
import { KLEINUNTERNEHMER_NOTE, formatInvoiceNumber, reviewInvoice } from "@/domain/invoice";
import { EMPTY_INVOICE_LETTER } from "@/domain/invoice-letter";
import { MILESTONE_CATEGORIES, MILESTONE_STATUSES, clampProgress } from "@/domain/milestones";
import { managerProblem } from "@/domain/org";
import { customerBuyerReferenceProblem, invoiceBuyerReferenceProblem } from "@/domain/xrechnung";
import { parseEuroToCents, parseQuantityMilli } from "@/domain/money";
import {
  buildCustomerPayment,
  buildExpense,
  buildPayroll,
  buildProfitDistribution,
  buildReserveAllocation,
  buildReserveLossOffset,
  buildSalesInvoice,
  buildShareholderLoanDrawdown,
  buildShareholderLoanInterest,
  buildShareholderLoanRepayment,
  buildShareholderPayout,
  buildVatPrepayment,
  reverseLines,
} from "@/domain/postings";
import { reserveDutyActive } from "@/domain/reserve";
import {
  DEFAULT_INVOICE_LINE_GROUPING,
  DEFAULT_INVOICE_LINE_ORDER,
  DEFAULT_INVOICE_QUANTITY_INPUT,
  DETAIL_PAGE_KEYS,
  isDetailSidebarMode,
  isInvoiceLineGrouping,
  isInvoiceLineOrder,
  isInvoiceQuantityInput,
  serializeDetailSidebarOverrides,
  type DetailSidebarOverrides,
} from "@/domain/settings";
import { salaryForMonth } from "@/domain/salary";
import { loanInterestCents, loanOutstandingCents } from "@/domain/shareholder-loan";
import { estimateContributions, payrollAmounts } from "@/domain/social";
import { isStateCode } from "@/domain/states";
import { durationMinutes, parseTimePersonRef, timeActivitiesProblem, timeWarnings } from "@/domain/time";
import { isSupportedVat, lineNetCents, summarizeVat } from "@/domain/vat";
import { removeUpload, saveUpload } from "./files";
import { connectBank, connectFintsBank, syncBankConnection, syncFintsConnection } from "./bank";
import { type ActionState, basisPoints, checked, euros, hoursToMinutes, optionalEuros, requireDate, text, wholeNumber } from "./form";
import { invoiceMoney } from "./invoice-math";
import { invoicePayloadSchema, journalPayloadSchema, type InvoicePayload } from "./payloads";
import { socialInput } from "./people";
import { entryLines, payrollSourceId, postJournal } from "./posting";
import { accountBalances, listSalaryPeriods, listShareholderLoans, loadCompany, loadHandover, loadVaultEntry, signedAccount } from "./queries";
import { decryptLocal, encryptLocal } from "./crypto";
import { importHandoverPackage, sealHandover as sealHandoverPackage } from "./handover";
import { ensureInvoiceHandover } from "./invoice-handover";
import { createShareToken, hashPassphrase } from "./share";
import {
  calculateTaxFiling as calculateFiling,
  checkTaxFiling as checkFiling,
  createCorrection as createFilingCorrection,
  createTaxFiling as createFiling,
  deleteTaxFiling as removeFiling,
  releaseTaxFiling as releaseFiling,
  reopenTaxFiling as reopenFiling,
  saveElsterSettings as writeElsterSettings,
  saveTaxFilingNote as writeFilingNote,
  submitTaxFilingManually as submitFilingManually,
} from "./tax-filings";
import { clearLastDeletion, readLastDeletion, rememberDeletion } from "./deletions";
import { isTrashKind, restoreDeleted, type RestoreResult } from "./trash";

const KINDS = ["regular", "minijob", "midijob", "apprentice", "managing_director"] as const;
const SV = ["automatic", "subject", "exempt"] as const;
const RECURRENCE = ["none", "monthly", "quarterly", "yearly"] as const;
const TASK_STATUS = ["open", "doing", "done"] as const;
const PROJECT_STATUS = ["active", "done", "paused"] as const;
const ABSENCE_KIND = ["vacation", "sick", "other"] as const;
const ABSENCE_STATUS = ["approved", "requested", "rejected"] as const;
const POLICY_KIND = ["health", "liability", "contents", "legal", "other"] as const;
const RESOLUTION_KIND = ["formation", "profit", "salary", "appointment", "other"] as const;
const LOAN_KIND = ["drawdown", "repayment", "interest"] as const;
const FOUNDER_HEALTH_KIND = ["private", "voluntary_statutory"] as const;
const STATUS_PROCEDURE = ["not_required", "requested", "completed"] as const;
const STATUS_OUTCOME = ["open", "not_socially_insured", "socially_insured"] as const;
const DOCUMENT_CATEGORY = ["corporate", "tax", "invoice", "employment", "insurance", "other"] as const;
const MILESTONE_STATUS = MILESTONE_STATUSES;
const MILESTONE_CATEGORY = MILESTONE_CATEGORIES;

function saved(message: string): ActionState {
  revalidatePath("/", "layout");
  return { error: "", message };
}

function go(path: string): never {
  revalidatePath("/", "layout");
  redirect(path);
}

function failed(error: unknown): ActionState {
  unstable_rethrow(error);
  if (error instanceof Error) {
    if (/UNIQUE constraint failed/i.test(error.message)) return { error: "That record already exists.", message: "" };
    return { error: error.message, message: "" };
  }
  return { error: "Something went wrong.", message: "" };
}

function oneOf<T extends string>(value: string, allowed: readonly T[], label: string): T {
  const found = allowed.find((item) => item === value);
  if (!found) throw new Error(`${label} is not recognized.`);
  return found;
}

function requiredId(formData: FormData, name = "id"): number {
  const value = wholeNumber(formData, name);
  if (!value) throw new Error("That record was not found.");
  return value;
}

function optionalId(formData: FormData, name = "id"): number | null {
  if (!text(formData, name)) return null;
  return requiredId(formData, name);
}

function requireCompany() {
  return loadCompany();
}

function readJson(formData: FormData): unknown {
  try {
    return JSON.parse(text(formData, "payload"));
  } catch {
    throw new Error("The form could not be read. Check the lines and try again.");
  }
}

function pricedLines(lines: InvoicePayload["lines"], klein: boolean) {
  return lines.map((line, index) => {
    const label = line.description || `line ${index + 1}`;
    const quantityMilli = parseQuantityMilli(line.quantity);
    const unitNetCents = parseEuroToCents(line.unitNet);
    if (quantityMilli === null || quantityMilli <= 0) throw new Error(`Quantity is not valid on ${label}.`);
    if (unitNetCents === null || unitNetCents < 0) throw new Error(`Price is not valid on ${label}.`);
    const vatBps = klein ? 0 : line.vatBps;
    if (!isSupportedVat(vatBps)) throw new Error("Unsupported VAT rate.");
    return {
      description: line.description,
      quantityMilli,
      unitNetCents,
      vatBps,
      netCents: lineNetCents(quantityMilli, unitNetCents),
      descriptionEdited: line.descriptionEdited,
      timeEntryId: line.timeEntryId,
      timeActivityId: line.timeActivityId,
    };
  });
}

/** A line taken from time must name a real activity, and an activity is billed once. */
function reviewInvoiceTimeLinks(
  db: ReturnType<typeof getDb>,
  lines: ReturnType<typeof pricedLines>,
  invoiceId: number | null,
  companyId: number,
) {
  const linked = lines.filter((line) => line.timeEntryId !== null || line.timeActivityId !== null);
  if (linked.length === 0) return;
  if (linked.some((line) => line.timeEntryId === null || line.timeActivityId === null)) {
    throw new Error("A time line needs both its time entry and its activity.");
  }
  const activityIds = linked.map((line) => line.timeActivityId!);
  if (new Set(activityIds).size !== activityIds.length) throw new Error("An activity appears twice on the invoice.");
  const found = db
    .select({ id: timeEntryActivities.id, entryId: timeEntryActivities.timeEntryId, companyId: timeEntries.companyId })
    .from(timeEntryActivities)
    .innerJoin(timeEntries, eq(timeEntries.id, timeEntryActivities.timeEntryId))
    .where(inArray(timeEntryActivities.id, activityIds))
    .all();
  if (found.length !== activityIds.length || found.some((row) => row.companyId !== companyId)) {
    throw new Error("A time activity was not found.");
  }
  const entryOf = new Map(found.map((row) => [row.id, row.entryId]));
  if (linked.some((line) => entryOf.get(line.timeActivityId!) !== line.timeEntryId)) {
    throw new Error("A time activity does not belong to its time entry.");
  }
  const conditions = [inArray(invoiceLines.timeActivityId, activityIds), isNull(invoices.deletedAt), ne(invoices.status, "void")];
  if (invoiceId !== null) conditions.push(ne(invoices.id, invoiceId));
  const taken = db
    .select({ id: invoiceLines.timeActivityId })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(...conditions))
    .all();
  if (taken.length > 0) throw new Error("A time activity is already on another invoice.");
}

export async function dismissSample(): Promise<ActionState> {
  getDb().update(companies).set({ isSample: false }).where(eq(companies.id, requireCompany().id)).run();
  return saved("Sample label hidden.");
}

export async function switchCompany(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData, "companyId");
    const db = getDb();
    const company = db.select().from(companies).where(eq(companies.id, id)).get();
    if (!company) throw new Error("Company not found.");
    db.transaction(() => {
      db.update(companies).set({ isActive: false }).where(eq(companies.isActive, true)).run();
      db.update(companies).set({ isActive: true }).where(eq(companies.id, id)).run();
    });
    await clearLastDeletion();
    return saved("Company switched.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveSettings(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const mode = text(formData, "detailSidebarMode");
    if (!isDetailSidebarMode(mode)) throw new Error("Choose a valid sidebar layout.");
    const lineOrderInput = text(formData, "invoiceLineOrder");
    if (lineOrderInput && !isInvoiceLineOrder(lineOrderInput)) throw new Error("Choose a valid order for invoice lines.");
    const invoiceLineOrder = lineOrderInput ? lineOrderInput : DEFAULT_INVOICE_LINE_ORDER;
    const groupingInput = text(formData, "invoiceLineGrouping");
    if (groupingInput && !isInvoiceLineGrouping(groupingInput)) throw new Error("Choose a valid grouping for invoice lines.");
    const invoiceLineGrouping = groupingInput ? groupingInput : DEFAULT_INVOICE_LINE_GROUPING;
    const quantityInputValue = text(formData, "invoiceQuantityInput");
    if (quantityInputValue && !isInvoiceQuantityInput(quantityInputValue)) throw new Error("Choose a valid quantity entry for invoice lines.");
    const invoiceQuantityInput = quantityInputValue ? quantityInputValue : DEFAULT_INVOICE_QUANTITY_INPUT;
    const overrides: DetailSidebarOverrides = {};
    for (const page of DETAIL_PAGE_KEYS) {
      const value = text(formData, `page.${page}`);
      if (!value) continue;
      if (!isDetailSidebarMode(value)) throw new Error("Choose a valid sidebar layout for the page.");
      overrides[page] = value;
    }
    const values = {
      detailSidebarMode: mode,
      detailSidebarOverrides: serializeDetailSidebarOverrides(overrides),
      invoiceLineOrder,
      invoiceLineGrouping,
      invoiceQuantityInput,
    };
    const hourlyRateCents = optionalEuros(formData, "hourlyRate", "The hourly rate");
    const db = getDb();
    if (db.select().from(appSettings).get()) {
      db.update(appSettings).set(values).where(eq(appSettings.id, 1)).run();
    } else {
      db.insert(appSettings).values({ id: 1, ...values }).run();
    }
    db.update(companies)
      .set({ hourlyRateCents })
      .where(eq(companies.id, requireCompany().id))
      .run();
    return saved("Settings saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveInvoiceTemplate(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const id = optionalId(formData);
    const name = text(formData, "name");
    if (!name) throw new Error("The template needs a name.");
    const values = {
      name,
      subject: text(formData, "subject"),
      salutation: text(formData, "salutation"),
      intro: text(formData, "intro"),
      payment: text(formData, "payment"),
      closing: text(formData, "closing"),
      signature: text(formData, "signature"),
    };
    const db = getDb();
    const duplicate = db
      .select()
      .from(invoiceTemplates)
      .where(and(
        eq(invoiceTemplates.companyId, company.id),
        eq(invoiceTemplates.name, name),
        id ? ne(invoiceTemplates.id, id) : undefined,
      ))
      .get();
    if (duplicate) throw new Error("A template with this name already exists.");
    if (id) {
      const existing = db
        .select()
        .from(invoiceTemplates)
        .where(and(eq(invoiceTemplates.id, id), eq(invoiceTemplates.companyId, company.id)))
        .get();
      if (!existing) throw new Error("Template not found.");
      db.update(invoiceTemplates).set(values).where(eq(invoiceTemplates.id, id)).run();
      return saved("Template updated.");
    }
    db.insert(invoiceTemplates).values({ companyId: company.id, ...values }).run();
    return saved("Template created.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteInvoiceTemplate(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .delete(invoiceTemplates)
      .where(and(eq(invoiceTemplates.id, id), eq(invoiceTemplates.companyId, requireCompany().id)))
      .run();
    return saved("Template removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function createCompany(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const legalName = text(formData, "legalName");
    if (!legalName) throw new Error("The company needs its legal name.");
    const legalForm = text(formData, "legalForm") || DEFAULT_LEGAL_FORM;
    if (!isLegalForm(legalForm)) throw new Error("Choose a legal form.");
    const shareCapitalCents = euros(formData, "shareCapital") ?? 0;
    if (shareCapitalCents < 0) throw new Error("Share capital cannot be negative.");
    if (isCorporation(legalForm) && shareCapitalCents < 100) throw new Error("Share capital is in euros. A UG can be formed from €1.");
    const db = getDb();
    db.transaction(() => {
      db.update(companies).set({ isActive: false }).where(eq(companies.isActive, true)).run();
      db.insert(companies)
        .values({
          legalName,
          legalForm,
          managingDirector: text(formData, "managingDirector"),
          street: text(formData, "street"),
          postalCode: text(formData, "postalCode"),
          city: text(formData, "city"),
          country: text(formData, "country") || "Deutschland",
          stateCode: isStateCode(text(formData, "stateCode")) ? text(formData, "stateCode") : "BE",
          taxNumber: text(formData, "taxNumber"),
          vatId: text(formData, "vatId").toUpperCase(),
          foundingDate: text(formData, "foundingDate") ? requireDate(text(formData, "foundingDate"), "The founding date") : todayIso(),
          shareCapitalCents,
          isActive: true,
        })
        .run();
    });
    return saved("Company added.");
  } catch (error) {
    return failed(error);
  }
}

export async function updateIdentity(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const legalName = text(formData, "legalName");
    if (!legalName) throw new Error("The company needs its legal name.");
    const shareCapitalCents = euros(formData, "shareCapital") ?? 0;
    const stateCode = text(formData, "stateCode");
    if (!isStateCode(stateCode)) throw new Error("Choose a federal state.");
    const legalForm = text(formData, "legalForm") || company.legalForm;
    if (!isLegalForm(legalForm)) throw new Error("Choose a legal form.");
    if (isCorporation(legalForm) && shareCapitalCents < 100) throw new Error("Share capital is in euros. A UG can be formed from €1.");
    if (shareCapitalCents < 0) throw new Error("Share capital cannot be negative.");
    getDb()
      .update(companies)
      .set({
        legalName,
        legalForm,
        street: text(formData, "street"),
        postalCode: text(formData, "postalCode"),
        city: text(formData, "city"),
        country: text(formData, "country") || "Deutschland",
        stateCode,
        registerCourt: text(formData, "registerCourt"),
        registerNumber: text(formData, "registerNumber"),
        managingDirector: text(formData, "managingDirector"),
        email: text(formData, "email"),
        phone: text(formData, "phone"),
        website: text(formData, "website"),
        ihk: text(formData, "ihk"),
        berufsgenossenschaft: text(formData, "berufsgenossenschaft"),
        foundingDate: requireDate(text(formData, "foundingDate"), "The founding date"),
        shareCapitalCents,
      })
      .where(eq(companies.id, company.id))
      .run();
    return saved("Company record saved. Changing the share capital does not register a capital increase.");
  } catch (error) {
    return failed(error);
  }
}

export async function updateTaxProfile(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const hebesatzPercent = wholeNumber(formData, "hebesatz");
    if (hebesatzPercent === null || hebesatzPercent > 900) throw new Error("Hebesatz is a whole percent, such as 410.");
    const additionalKvBps = basisPoints(formData, "additionalKv");
    if (additionalKvBps === null || additionalKvBps > 5000) throw new Error("Additional contribution is a percent, such as 2,90.");
    const kleinunternehmer = checked(formData, "kleinunternehmer");
    const submittedVat = wholeNumber(formData, "defaultVat");
    const defaultVatBps = kleinunternehmer ? 0 : submittedVat;
    if (defaultVatBps === null || !isSupportedVat(defaultVatBps)) throw new Error("Choose 0%, 7%, or 19%.");
    const priorYearRevenueCents = euros(formData, "priorYearRevenue");
    const lossCarryforwardCents = euros(formData, "lossCarryforward");
    if (priorYearRevenueCents === null || lossCarryforwardCents === null) {
      throw new Error("Enter prior-year turnover and the loss carryforward. Use 0 if there is none.");
    }
    const fiscalYearStartMonth = wholeNumber(formData, "fiscalYearStartMonth");
    if (!fiscalYearStartMonth || fiscalYearStartMonth > 12) throw new Error("Choose the first month of the financial year.");
    getDb()
      .update(companies)
      .set({
        taxNumber: text(formData, "taxNumber"),
        vatId: text(formData, "vatId").toUpperCase(),
        economicId: text(formData, "economicId"),
        kleinunternehmer,
        vatPermanentExtension: checked(formData, "vatPermanentExtension"),
        usesTaxAdvisor: checked(formData, "usesTaxAdvisor"),
        hebesatzPercent,
        additionalKvBps,
        defaultVatBps,
        priorYearRevenueCents,
        lossCarryforwardCents,
        fiscalYearStartMonth,
      })
      .where(eq(companies.id, company.id))
      .run();
    return saved("Tax profile saved. Waiving or keeping the small-business exemption is a decision to confirm with an adviser.");
  } catch (error) {
    return failed(error);
  }
}

export async function updateBank(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const invoicePrefix = text(formData, "invoicePrefix");
    if (!/^[\w./-]{1,12}$/.test(invoicePrefix)) throw new Error("The invoice prefix can use letters, digits, and - . /");
    const paymentTermsDays = wholeNumber(formData, "paymentTermsDays");
    if (paymentTermsDays === null || paymentTermsDays > 180) throw new Error("Payment terms are a number of days, up to 180.");
    getDb()
      .update(companies)
      .set({
        iban: text(formData, "iban").replace(/\s/g, "").toUpperCase(),
        bic: text(formData, "bic").replace(/\s/g, "").toUpperCase(),
        bankName: text(formData, "bankName"),
        invoicePrefix,
        paymentTermsDays,
      })
      .where(eq(companies.id, company.id))
      .run();
    return saved("Bank and invoice settings saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveBankConnection(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const login = text(formData, "login");
    if (!login) throw new Error("The Qonto sign-in is missing.");
    if (!/^[A-Za-z0-9._-]+$/.test(login)) throw new Error("The Qonto sign-in has an unexpected format.");
    const environment = oneOf(text(formData, "environment") || "production", ["production", "sandbox"] as const, "Environment");
    const db = getDb();
    const existing = db
      .select()
      .from(bankConnections)
      .where(and(eq(bankConnections.companyId, company.id), eq(bankConnections.provider, "qonto")))
      .get();
    const secretKey = text(formData, "secretKey") || existing?.secretKey || "";
    if (!secretKey) throw new Error("The Qonto secret key is missing.");
    const stagingToken = text(formData, "stagingToken") || existing?.stagingToken || "";
    if (environment === "sandbox" && !stagingToken) throw new Error("A sandbox token is required for the Qonto sandbox.");

    const result = await connectBank({ companyId: company.id, login, secretKey, environment, stagingToken });
    revalidatePath("/", "layout");
    if (result.transactionError) {
      return { error: result.transactionError, message: "Qonto connected. Accounts were loaded." };
    }
    return {
      error: "",
      message: `Qonto connected. ${result.accounts} accounts and ${result.transactions} transactions were loaded.`,
    };
  } catch (error) {
    return failed(error);
  }
}

export async function syncBank(_state: ActionState, _formData: FormData): Promise<ActionState> {
  try {
    const result = await syncBankConnection(requireCompany().id);
    return saved(`Qonto synchronized. ${result.accounts} accounts and ${result.transactions} transactions.`);
  } catch (error) {
    return failed(error);
  }
}

export async function disconnectBank(_state: ActionState, _formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    getDb()
      .delete(bankConnections)
      .where(and(eq(bankConnections.companyId, company.id), eq(bankConnections.provider, "qonto")))
      .run();
    return saved("The Qonto connection was removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveFintsBankConnection(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const bankId = text(formData, "bankId").replace(/\s/g, "");
    if (!/^\d{8}$/.test(bankId)) throw new Error("The Bankleitzahl needs eight digits.");
    const bankUrl = text(formData, "bankUrl");
    if (!/^https:\/\//i.test(bankUrl)) throw new Error("The FinTS address needs an https:// URL.");
    const userId = text(formData, "userId");
    if (!userId) throw new Error("The FinTS user ID is missing.");
    const productId = text(formData, "productId");
    if (!productId) throw new Error("A FinTS product ID is required. Register one free of charge at fints.org.");
    const productVersion = text(formData, "productVersion") || "1.0";
    const customerId = text(formData, "customerId");

    const existing = getDb()
      .select()
      .from(bankConnections)
      .where(and(eq(bankConnections.companyId, company.id), eq(bankConnections.provider, "fints")))
      .get();
    const pin = text(formData, "pin") || existing?.secretKey || "";
    if (!pin) throw new Error("The FinTS PIN is missing.");

    const bank = lookupBankByCode(bankId);
    const bankName = bank?.name || text(formData, "bankName") || "FinTS";

    const result = await connectFintsBank({
      companyId: company.id,
      bankId,
      bankUrl,
      userId,
      pin,
      customerId,
      productId,
      productVersion,
      bankName,
    });
    revalidatePath("/", "layout");
    if (result.transactionError) {
      return { error: result.transactionError, message: `${bankName} connected. Accounts were loaded.` };
    }
    return {
      error: "",
      message: `${bankName} connected. ${result.accounts} accounts and ${result.transactions} transactions were loaded.`,
    };
  } catch (error) {
    return failed(error);
  }
}

export async function syncFintsBank(_state: ActionState, _formData: FormData): Promise<ActionState> {
  try {
    const result = await syncFintsConnection(requireCompany().id);
    return saved(`Synchronized. ${result.accounts} accounts and ${result.transactions} transactions.`);
  } catch (error) {
    return failed(error);
  }
}

export async function disconnectFintsBank(_state: ActionState, _formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    getDb()
      .delete(bankConnections)
      .where(and(eq(bankConnections.companyId, company.id), eq(bankConnections.provider, "fints")))
      .run();
    return saved("The FinTS connection was removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function addShareholder(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const name = text(formData, "name");
    if (!name) throw new Error("The shareholder needs a name.");
    const shareBps = basisPoints(formData, "share");
    if (shareBps === null || shareBps > 10_000) throw new Error("The share is a percent, such as 100.");
    const nominalCents = euros(formData, "nominal");
    if (nominalCents === null) throw new Error("Enter the nominal amount. Use 0 if you only want to record the percent.");
    getDb()
      .insert(shareholders)
      .values({ companyId: requireCompany().id, name, street: text(formData, "street"), postalCode: text(formData, "postalCode"), city: text(formData, "city"), shareBps, nominalCents })
      .run();
    return saved("Shareholder added.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteShareholder(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const id = requiredId(formData);
    getDb()
      .update(shareholders)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(shareholders.id, id), eq(shareholders.companyId, company.id)))
      .run();
    await rememberDeletion("shareholder", id);
    return saved("Shareholder removed.");
  } catch (error) {
    return failed(error);
  }
}

function requireLoan(formData: FormData) {
  const id = requiredId(formData, "loanId");
  const loan = getDb()
    .select()
    .from(shareholderLoans)
    .where(and(eq(shareholderLoans.id, id), eq(shareholderLoans.companyId, requireCompany().id)))
    .get();
  if (!loan) throw new Error("Shareholder loan not found.");
  return loan;
}

function loanMovements(loanId: number) {
  return getDb().select().from(shareholderLoanMovements).where(eq(shareholderLoanMovements.loanId, loanId)).all();
}

export async function addShareholderLoan(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const shareholderId = requiredId(formData, "shareholderId");
    const shareholder = getDb()
      .select()
      .from(shareholders)
      .where(and(eq(shareholders.id, shareholderId), eq(shareholders.companyId, company.id), isNull(shareholders.deletedAt)))
      .get();
    if (!shareholder) throw new Error("Shareholder not found.");
    const amountCents = euros(formData, "amount");
    if (amountCents === null || amountCents <= 0) throw new Error("Enter the loan amount.");
    const openedOn = requireDate(text(formData, "openedOn"), "The loan");
    const interestRaw = text(formData, "interest");
    const interestBps = interestRaw ? basisPoints(formData, "interest") : 0;
    if (interestBps === null || interestBps < 0 || interestBps > 5000) throw new Error("Interest is a percent, such as 2,00.");
    const label = text(formData, "label") || "Gesellschafterdarlehen";
    const notes = text(formData, "notes");
    const db = getDb();
    db.transaction(() => {
      const created = db
        .insert(shareholderLoans)
        .values({ companyId: company.id, shareholderId, label, openedOn, principalCents: amountCents, interestBps, notes, createdAt: new Date().toISOString() })
        .run();
      const loanId = Number(created.lastInsertRowid);
      const movement = db
        .insert(shareholderLoanMovements)
        .values({ loanId, movedOn: openedOn, kind: "drawdown", amountCents, note: notes, journalEntryId: null })
        .run();
      const movementId = Number(movement.lastInsertRowid);
      const entryId = postJournal(db, {
        companyId: company.id,
        date: openedOn,
        memo: `Darlehen von ${shareholder.name}`,
        source: "shareholder-loan",
        sourceId: `loan:${loanId}:${movementId}`,
        lines: buildShareholderLoanDrawdown(amountCents),
      });
      db.update(shareholderLoanMovements).set({ journalEntryId: entryId }).where(eq(shareholderLoanMovements.id, movementId)).run();
    });
    return saved("Shareholder loan recorded. The drawdown is a liability to the shareholder, not income.");
  } catch (error) {
    return failed(error);
  }
}

export async function addShareholderLoanMovement(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const loan = requireLoan(formData);
    const kind = oneOf(text(formData, "kind"), LOAN_KIND, "Loan movement");
    const movedOn = requireDate(text(formData, "movedOn"), "The loan movement");
    const movements = loanMovements(loan.id);
    const outstanding = loanOutstandingCents(loan.principalCents, movements);
    let amountCents: number | null;
    if (kind === "interest" && !text(formData, "amount")) {
      amountCents = loanInterestCents(outstanding, loan.interestBps);
      if (amountCents <= 0) throw new Error("The loan has no interest rate or no outstanding balance. Enter the interest amount.");
    } else {
      amountCents = euros(formData, "amount");
      if (amountCents === null || amountCents <= 0) throw new Error("Enter the amount.");
    }
    if (kind === "repayment" && amountCents > outstanding) throw new Error("The repayment is larger than the outstanding loan.");
    const db = getDb();
    db.transaction(() => {
      const created = db
        .insert(shareholderLoanMovements)
        .values({ loanId: loan.id, movedOn, kind, amountCents, note: text(formData, "note"), journalEntryId: null })
        .run();
      const movementId = Number(created.lastInsertRowid);
      const lines = kind === "drawdown"
        ? buildShareholderLoanDrawdown(amountCents)
        : kind === "repayment"
          ? buildShareholderLoanRepayment(amountCents)
          : buildShareholderLoanInterest(amountCents, checked(formData, "paidNow"));
      const memo = kind === "drawdown"
        ? `Weitere Darlehensauszahlung ${loan.label}`
        : kind === "repayment"
          ? `Tilgung ${loan.label}`
          : `Zinsen ${loan.label}`;
      const entryId = postJournal(db, {
        companyId: requireCompany().id,
        date: movedOn,
        memo,
        source: "shareholder-loan",
        sourceId: `loan:${loan.id}:${movementId}`,
        lines,
      });
      db.update(shareholderLoanMovements).set({ journalEntryId: entryId }).where(eq(shareholderLoanMovements.id, movementId)).run();
    });
    return saved(kind === "interest"
      ? "Interest posted as a financing expense. It is not salary."
      : kind === "repayment"
        ? "Loan repayment posted. It reduces the liability to the shareholder."
        : "Further drawdown posted as a liability to the shareholder.");
  } catch (error) {
    return failed(error);
  }
}

export async function recordReserve(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    if (!reserveDutyActive(company.shareCapitalCents)) {
      throw new Error("The statutory reserve duty applies while share capital is below the GmbH minimum.");
    }
    const year = wholeNumber(formData, "year");
    if (!year || year < 2000 || year > 2100) throw new Error("Enter the financial year.");
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the amount to allocate.");
    const db = getDb();
    const existing = db
      .select()
      .from(reserveMovements)
      .where(and(eq(reserveMovements.companyId, company.id), eq(reserveMovements.year, year), eq(reserveMovements.kind, "allocation")))
      .get();
    if (existing) throw new Error("That year already has a reserve allocation.");
    const movedOn = requireDate(text(formData, "movedOn"), "The allocation");
    const note = text(formData, "note");
    db.transaction(() => {
      const entryId = postJournal(db, {
        companyId: company.id,
        date: movedOn,
        memo: `Statutory reserve ${year}`,
        source: "reserve",
        sourceId: `allocation:${year}`,
        lines: buildReserveAllocation(amountCents),
      });
      db.insert(reserveMovements).values({ companyId: company.id, year, movedOn, kind: "allocation", amountCents, note, journalEntryId: entryId }).run();
    });
    return saved("Reserve allocation posted.");
  } catch (error) {
    return failed(error);
  }
}

export async function offsetReserve(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the amount to offset.");
    const balance = signedAccount(accountBalances(), ACCOUNTS.reserve);
    if (amountCents > balance) throw new Error("The offset is larger than the statutory reserve.");
    const movedOn = requireDate(text(formData, "movedOn"), "The offset");
    const note = text(formData, "note");
    const db = getDb();
    const company = requireCompany();
    db.transaction(() => {
      const created = db
        .insert(reserveMovements)
        .values({ companyId: company.id, year: Number(movedOn.slice(0, 4)), movedOn, kind: "offset", amountCents, note, journalEntryId: null })
        .run();
      const id = Number(created.lastInsertRowid);
      const entryId = postJournal(db, {
        companyId: company.id,
        date: movedOn,
        memo: note || "Offset statutory reserve against a loss",
        source: "reserve",
        sourceId: `offset:${id}`,
        lines: buildReserveLossOffset(amountCents),
      });
      db.update(reserveMovements).set({ journalEntryId: entryId }).where(eq(reserveMovements.id, id)).run();
    });
    return saved("Loss offset posted. This does not increase share capital.");
  } catch (error) {
    return failed(error);
  }
}

export async function addPolicy(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const label = text(formData, "label");
    if (!label) throw new Error("The policy needs a name.");
    const premiumRaw = text(formData, "premium");
    const monthlyPremiumCents = premiumRaw ? euros(formData, "premium") : 0;
    if (monthlyPremiumCents === null) throw new Error("Premium is an amount in euros. Use 0 if you do not pay monthly.");
    const renewalRaw = text(formData, "renewalDate");
    getDb()
      .insert(policies)
      .values({
        companyId: requireCompany().id,
        label,
        kind: oneOf(text(formData, "kind"), POLICY_KIND, "Cover"),
        provider: text(formData, "provider"),
        policyNumber: text(formData, "policyNumber"),
        monthlyPremiumCents,
        renewalDate: renewalRaw ? requireDate(renewalRaw, "The renewal") : null,
        notes: text(formData, "notes"),
      })
      .run();
    return saved("Policy saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function deletePolicy(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(policies)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(policies.id, id), eq(policies.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("policy", id);
    return saved("Policy removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveCustomer(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const name = text(formData, "name");
    if (!name) throw new Error("The customer needs a name.");
    const kind = text(formData, "kind") || DEFAULT_CUSTOMER_KIND;
    if (!isCustomerKind(kind)) throw new Error("Choose a customer type.");
    const buyerReference = text(formData, "buyerReference");
    const referenceProblem = customerBuyerReferenceProblem(kind, buyerReference);
    if (referenceProblem) throw new Error(referenceProblem);
    const values = {
      kind,
      name,
      street: text(formData, "street"),
      postalCode: text(formData, "postalCode"),
      city: text(formData, "city"),
      country: text(formData, "country") || "Deutschland",
      email: text(formData, "email"),
      website: text(formData, "website"),
      vatId: text(formData, "vatId").toUpperCase(),
      buyerReference,
      hourlyRateCents: optionalEuros(formData, "hourlyRate", "The customer hourly rate"),
    };
    const id = optionalId(formData);
    const db = getDb();
    const company = requireCompany();
    if (id) {
      const existing = db.select().from(customers).where(and(eq(customers.id, id), eq(customers.companyId, company.id))).get();
      if (!existing) throw new Error("Customer not found.");
      db.update(customers).set(values).where(eq(customers.id, id)).run();
      return saved("Customer saved.");
    }
    db.insert(customers).values({ ...values, companyId: company.id }).run();
    return saved("Customer added.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveContact(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const firstName = text(formData, "firstName");
    const lastName = text(formData, "lastName");
    if (!firstName && !lastName) throw new Error("The contact needs a name.");
    const db = getDb();
    const company = requireCompany();
    const customerId = optionalId(formData, "customerId");
    if (customerId && !db.select().from(customers).where(and(eq(customers.id, customerId), eq(customers.companyId, company.id))).get()) {
      throw new Error("Customer not found.");
    }
    const values = {
      customerId,
      firstName,
      lastName,
      role: text(formData, "role"),
      email: text(formData, "email"),
      phone: text(formData, "phone"),
      notes: text(formData, "notes"),
    };
    const id = optionalId(formData);
    if (id) {
      const existing = db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.companyId, company.id))).get();
      if (!existing) throw new Error("Contact not found.");
      db.update(contacts).set(values).where(eq(contacts.id, id)).run();
      return saved("Contact saved.");
    }
    db.insert(contacts).values({ ...values, companyId: company.id }).run();
    return saved("Contact added.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteContact(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const company = requireCompany();
    db.update(contacts)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(contacts.id, id), eq(contacts.companyId, company.id), isNull(contacts.deletedAt)))
      .run();
    await rememberDeletion("contact", id);
    return saved("Contact removed. Time entries keep their name.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveInvoice(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const parsed = invoicePayloadSchema.safeParse(readJson(formData));
    if (!parsed.success) return { error: "The invoice could not be read. Check the lines and dates.", message: "" };
    const payload = parsed.data;
    const intent = text(formData, "intent") === "issue" ? "issue" : "draft";
    const letter = payload.letter ?? EMPTY_INVOICE_LETTER;
    const db = getDb();
    const company = requireCompany();
    const lines = pricedLines(payload.lines, company.kleinunternehmer);
    const summary = summarizeVat(
      lines.map((line) => ({ netCents: line.netCents, vatBps: line.vatBps })),
      company.kleinunternehmer,
    );
    const exemptionNote = company.kleinunternehmer ? KLEINUNTERNEHMER_NOTE : "";
    const invoiceId = db.transaction(() => {
      const customerId = resolveCustomer(db, payload, company.id);
      const customer = db.select().from(customers).where(eq(customers.id, customerId)).get();
      if (!customer) throw new Error("Choose a customer.");
      reviewInvoiceTimeLinks(db, lines, payload.invoiceId, company.id);
      if (intent === "issue") {
        const review = reviewInvoice({
          legalName: company.legalName,
          legalForm: company.legalForm,
          supplierStreet: company.street,
          supplierPostalCode: company.postalCode,
          supplierCity: company.city,
          taxNumber: company.taxNumber,
          vatId: company.vatId,
          registerCourt: company.registerCourt,
          registerNumber: company.registerNumber,
          managingDirector: company.managingDirector,
          iban: company.iban,
          customerName: customer.name,
          customerStreet: customer.street,
          customerPostalCode: customer.postalCode,
          customerCity: customer.city,
          issueDate: payload.issueDate,
          serviceDate: payload.serviceDate,
          lines: lines.map((line) => ({ description: line.description, quantityMilli: line.quantityMilli, netCents: line.netCents })),
          kleinunternehmer: company.kleinunternehmer,
          exemptionNote,
          vatCents: summary.vatCents,
        });
        if (review.blockers.length > 0) throw new Error(review.blockers.join(" "));
      }
      const header = {
        customerId,
        issueDate: payload.issueDate,
        serviceDate: payload.serviceDate,
        dueDate: payload.dueDate,
        notes: payload.notes.trim(),
        exemptionNote,
        buyerReference: payload.buyerReference,
        amountDisplay: payload.amountDisplay,
        lineGrouping: payload.lineGrouping,
        quantityInput: payload.quantityInput ?? null,
        showCustomerInLines: payload.showCustomerInLines,
        showProjectInLines: payload.showProjectInLines,
        letterSubject: letter.subject,
        letterSalutation: letter.salutation,
        letterIntro: letter.intro,
        letterPayment: letter.payment,
        letterClosing: letter.closing,
        letterSignature: letter.signature,
      };
      let id = payload.invoiceId;
      if (id) {
        const existing = db
          .select()
          .from(invoices)
          .where(and(eq(invoices.id, id), eq(invoices.companyId, company.id), isNull(invoices.deletedAt)))
          .get();
        if (!existing) throw new Error("Invoice not found.");
        if (existing.status !== "draft") throw new Error("Only a draft can be edited.");
        db.update(invoices).set(header).where(eq(invoices.id, id)).run();
        db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id)).run();
      } else {
        const created = db.insert(invoices).values({ ...header, companyId: company.id, number: null, status: "draft", journalEntryId: null }).run();
        id = Number(created.lastInsertRowid);
      }
      lines.forEach((line, index) => {
        db.insert(invoiceLines)
          .values({
            invoiceId: id!,
            position: index + 1,
            description: line.description,
            quantityMilli: line.quantityMilli,
            unitNetCents: line.unitNetCents,
            vatBps: line.vatBps,
            descriptionEdited: line.descriptionEdited,
            timeEntryId: line.timeEntryId,
            timeActivityId: line.timeActivityId,
          })
          .run();
      });
      if (intent === "issue") {
        const fresh = db.select().from(companies).where(eq(companies.id, company.id)).get();
        if (!fresh) throw new Error("The company record is missing.");
        const number = formatInvoiceNumber(fresh.invoicePrefix, Number(payload.issueDate.slice(0, 4)), fresh.nextInvoiceSeq);
        db.update(companies).set({ nextInvoiceSeq: fresh.nextInvoiceSeq + 1 }).where(eq(companies.id, fresh.id)).run();
        const entryId = postJournal(db, {
          companyId: company.id,
          date: payload.issueDate,
          memo: `Invoice ${number}`,
          source: "invoice",
          sourceId: String(id),
          lines: buildSalesInvoice({ kleinunternehmer: company.kleinunternehmer, byRate: summary.byRate }),
        });
        db.update(invoices).set({ number, status: "issued", journalEntryId: entryId, exemptionNote }).where(eq(invoices.id, id!)).run();
      }
      return id!;
    });
    if (intent === "issue") {
      // The invoice is already numbered and posted. A PDF or handover problem
      // must not turn a successful issue into an error the user cannot undo;
      // `bun run db:invoice-handovers` can repair it later.
      try {
        await ensureInvoiceHandover(invoiceId);
      } catch (error) {
        console.error("The invoice handover could not be created.", error);
      }
    }
    go(`/invoices/${invoiceId}`);
  } catch (error) {
    return failed(error);
  }
}

function resolveCustomer(db: ReturnType<typeof getDb>, payload: InvoicePayload, companyId: number): number {
  if (payload.customerMode === "existing") {
    if (!payload.customerId) throw new Error("Choose a customer.");
    const customer = db.select().from(customers).where(and(eq(customers.id, payload.customerId), eq(customers.companyId, companyId))).get();
    if (!customer) throw new Error("Choose a customer.");
    return customer.id;
  }
  if (!payload.newCustomer.name) throw new Error("The customer needs a name.");
  const created = db
    .insert(customers)
    .values({
      companyId,
      kind: payload.newCustomer.kind,
      name: payload.newCustomer.name,
      street: payload.newCustomer.street,
      postalCode: payload.newCustomer.postalCode,
      city: payload.newCustomer.city,
      country: payload.newCustomer.country || "Deutschland",
      email: payload.newCustomer.email,
      vatId: payload.newCustomer.vatId.toUpperCase(),
      buyerReference: payload.buyerReference,
    })
    .run();
  return Number(created.lastInsertRowid);
}

export async function saveBuyerReference(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData, "invoiceId");
    const buyerReference = text(formData, "buyerReference");
    const db = getDb();
    const company = requireCompany();
    const invoice = db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.companyId, company.id), isNull(invoices.deletedAt))).get();
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.status === "draft" || invoice.status === "void") throw new Error("The buyer reference on this invoice cannot be changed.");
    const customer = db.select().from(customers).where(and(eq(customers.id, invoice.customerId), eq(customers.companyId, company.id))).get();
    if (!customer) throw new Error("Customer not found.");
    const problem = invoiceBuyerReferenceProblem(normalizeCustomerKind(customer.kind), buyerReference);
    if (problem) throw new Error(problem);
    db.update(invoices).set({ buyerReference }).where(eq(invoices.id, id)).run();
    return saved("Buyer reference saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function recordPayment(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData, "invoiceId");
    const db = getDb();
    const company = requireCompany();
    const invoice = db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.companyId, company.id), isNull(invoices.deletedAt))).get();
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.status === "draft" || invoice.status === "void") throw new Error("This invoice cannot take a payment.");
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the amount received.");
    const paidOn = requireDate(text(formData, "paidOn"), "The payment");
    const openCents = invoiceMoney(db, id).openCents;
    if (amountCents > openCents) throw new Error("That payment is more than the open amount.");
    db.transaction(() => {
      const created = db.insert(payments).values({ invoiceId: id, paidOn, amountCents, journalEntryId: null }).run();
      const paymentId = Number(created.lastInsertRowid);
      const entryId = postJournal(db, {
        companyId: company.id,
        date: paidOn,
        memo: `Payment ${invoice.number ?? id}`,
        source: "payment",
        sourceId: String(paymentId),
        lines: buildCustomerPayment(amountCents),
      });
      db.update(payments).set({ journalEntryId: entryId }).where(eq(payments.id, paymentId)).run();
      db.update(invoices)
        .set({ status: amountCents === openCents ? "paid" : "partial" })
        .where(eq(invoices.id, id))
        .run();
    });
    return saved("Payment posted.");
  } catch (error) {
    return failed(error);
  }
}

export async function voidInvoice(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData, "invoiceId");
    const db = getDb();
    const company = requireCompany();
    const invoice = db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.companyId, company.id), isNull(invoices.deletedAt))).get();
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.status === "draft") throw new Error("Delete the draft instead of voiding it.");
    if (invoice.status === "void") throw new Error("This invoice is already void.");
    const today = todayIso();
    db.transaction(() => {
      const money = invoiceMoney(db, id);
      for (const payment of money.payments) {
        if (!payment.journalEntryId) continue;
        postJournal(db, {
          companyId: company.id,
          date: today,
          memo: `Reverse payment on ${invoice.number ?? id}`,
          source: "reversal",
          sourceId: `payment:${payment.id}`,
          lines: reverseLines(entryLines(db, payment.journalEntryId)),
        });
      }
      if (invoice.journalEntryId) {
        postJournal(db, {
          companyId: company.id,
          date: today,
          memo: `Reverse invoice ${invoice.number ?? id}`,
          source: "reversal",
          sourceId: `invoice:${invoice.id}`,
          lines: reverseLines(entryLines(db, invoice.journalEntryId)),
        });
      }
      db.update(invoices).set({ status: "void" }).where(eq(invoices.id, id)).run();
    });
    return saved("Voided. This is a reversal in the ledger, not a credit-note PDF.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteDraft(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData, "invoiceId");
    const db = getDb();
    const company = requireCompany();
    const invoice = db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.companyId, company.id), isNull(invoices.deletedAt))).get();
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.status !== "draft" || invoice.journalEntryId) throw new Error("Only a draft can be deleted.");
    db.update(invoices).set({ deletedAt: new Date().toISOString() }).where(eq(invoices.id, id)).run();
    await rememberDeletion("invoice", id);
    go("/invoices");
  } catch (error) {
    return failed(error);
  }
}

export async function saveExpense(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const account = CHART.find((item) => item.code === text(formData, "account") && item.type === "expense");
    if (!account) throw new Error("Choose an expense account.");
    const netCents = euros(formData, "net");
    if (!netCents) throw new Error("Enter the net amount.");
    const vatBps = wholeNumber(formData, "vatBps");
    if (vatBps === null || !isSupportedVat(vatBps)) throw new Error("Choose a VAT rate.");
    const memo = text(formData, "memo");
    if (!memo) throw new Error("Add a short description.");
    const db = getDb();
    postJournal(db, {
      companyId: requireCompany().id,
      date: requireDate(text(formData, "date"), "The expense"),
      memo,
      source: "expense",
      sourceId: null,
      lines: buildExpense({ expenseAccount: account.code, netCents, vatBps, paidNow: checked(formData, "paidNow") }),
    });
    return saved("Expense posted.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveVatPayment(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the amount paid to the tax office.");
    const db = getDb();
    postJournal(db, {
      companyId: requireCompany().id,
      date: requireDate(text(formData, "date"), "The payment"),
      memo: text(formData, "memo") || "VAT prepayment",
      source: "vat-prepayment",
      sourceId: null,
      lines: buildVatPrepayment(amountCents),
    });
    return saved("VAT prepayment posted to account 1780.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveJournal(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const parsed = journalPayloadSchema.safeParse(readJson(formData));
    if (!parsed.success) return { error: "The journal entry could not be read.", message: "" };
    const lines: DraftLine[] = parsed.data.lines.map((line) => {
      const debitCents = line.debit.trim() ? parseEuroToCents(line.debit) : 0;
      const creditCents = line.credit.trim() ? parseEuroToCents(line.credit) : 0;
      if (debitCents === null || creditCents === null) throw new Error("Check the amounts. Use euros, such as 49,90.");
      return { accountCode: line.accountCode, debitCents, creditCents };
    });
    postJournal(getDb(), { companyId: requireCompany().id, date: parsed.data.date, memo: parsed.data.memo, source: "manual", sourceId: null, lines });
    return saved("Journal entry posted.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveEmployee(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const firstName = text(formData, "firstName");
    const lastName = text(formData, "lastName");
    if (!firstName || !lastName) throw new Error("First and last name are required.");
    const weeklyMinutes = hoursToMinutes(text(formData, "weeklyHours"));
    if (weeklyMinutes === null || weeklyMinutes < 60 || weeklyMinutes > 80 * 60) throw new Error("Weekly hours look wrong.");
    const workdaysPerWeek = wholeNumber(formData, "workdays");
    if (!workdaysPerWeek || workdaysPerWeek > 6) throw new Error("Workdays per week are from 1 to 6.");
    const vacationDays = wholeNumber(formData, "vacationDays");
    if (vacationDays === null || vacationDays > 60) throw new Error("Vacation days are a whole number up to 60.");
    const grossMonthlyCents = euros(formData, "gross");
    if (!grossMonthlyCents) throw new Error("Enter the monthly gross.");
    const ownershipBps = basisPoints(formData, "ownership");
    if (ownershipBps === null || ownershipBps > 10_000) throw new Error("Ownership is a percent, such as 50 or 100.");
    const careDiscountSteps = text(formData, "careSteps") ? wholeNumber(formData, "careSteps") : 0;
    if (careDiscountSteps === null || careDiscountSteps > 4) throw new Error("Care discount steps are from 0 to 4.");
    const additionalRaw = text(formData, "additionalKv");
    let additionalKvBps: number | null = null;
    if (additionalRaw) {
      additionalKvBps = basisPoints(formData, "additionalKv");
      if (additionalKvBps === null || additionalKvBps > 5000) throw new Error("Additional contribution is a percent, such as 2,90.");
    }
    const startDate = requireDate(text(formData, "startDate"), "The start");
    const endRaw = text(formData, "endDate");
    const endDate = endRaw ? requireDate(endRaw, "The end") : null;
    if (endDate && endDate < startDate) throw new Error("The end date is before the start date.");
    const db = getDb();
    const company = requireCompany();
    const shareholderId = optionalId(formData, "shareholderId");
    if (shareholderId && !db.select().from(shareholders).where(and(eq(shareholders.id, shareholderId), eq(shareholders.companyId, company.id))).get()) {
      throw new Error("Shareholder not found.");
    }
    const id = optionalId(formData);
    const managerId = optionalId(formData, "managerId");
    if (managerId !== null) {
      const companyPeople = db
        .select({ id: employees.id, managerId: employees.managerId })
        .from(employees)
        .where(eq(employees.companyId, company.id))
        .all();
      const problem = managerProblem(companyPeople, id, managerId);
      if (problem) throw new Error(problem);
    }
    const values = {
      firstName,
      lastName,
      role: text(formData, "role"),
      kind: oneOf(text(formData, "kind"), KINDS, "Employment"),
      shareholderId,
      managerId,
      svStatus: oneOf(text(formData, "svStatus"), SV, "Social-insurance status"),
      ownershipBps,
      street: text(formData, "street"),
      postalCode: text(formData, "postalCode"),
      city: text(formData, "city"),
      email: text(formData, "email"),
      phone: text(formData, "phone"),
      startDate,
      endDate,
      weeklyMinutes,
      workdaysPerWeek,
      vacationDays,
      grossMonthlyCents,
      taxClass: text(formData, "taxClass"),
      taxId: text(formData, "taxId"),
      svNumber: text(formData, "svNumber"),
      churchTax: checked(formData, "churchTax"),
      healthInsuranceName: text(formData, "healthInsuranceName"),
      additionalKvBps,
      childlessSurcharge: checked(formData, "childless"),
      careDiscountSteps,
      minijobPublicHealth: checked(formData, "minijobPublicHealth"),
      pensionOptOut: checked(formData, "pensionOptOut"),
      flatTax: checked(formData, "flatTax"),
      notes: text(formData, "notes"),
    };
    if (id) {
      const existing = db.select().from(employees).where(and(eq(employees.id, id), eq(employees.companyId, company.id))).get();
      if (!existing) throw new Error("Person not found.");
      db.update(employees).set(values).where(eq(employees.id, id)).run();
      go(`/people/${id}`);
    }
    const created = db.insert(employees).values({ ...values, companyId: company.id }).run();
    go(`/people/${Number(created.lastInsertRowid)}`);
  } catch (error) {
    return failed(error);
  }
}

function requireEmployee(formData: FormData) {
  const employeeId = requiredId(formData, "employeeId");
  const employee = getDb().select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.companyId, requireCompany().id))).get();
  if (!employee) throw new Error("Person not found.");
  return employee;
}

export async function saveSalaryPeriod(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    const validFrom = requireDate(text(formData, "validFrom"), "The salary change");
    const grossMonthlyCents = euros(formData, "gross");
    if (!grossMonthlyCents) throw new Error("Enter the new monthly gross.");
    const db = getDb();
    const existing = db
      .select()
      .from(salaryPeriods)
      .where(and(eq(salaryPeriods.employeeId, employee.id), eq(salaryPeriods.validFrom, validFrom)))
      .get();
    if (existing && !existing.deletedAt) throw new Error("There is already a salary change on that date.");
    if (existing) {
      db.update(salaryPeriods)
        .set({ grossMonthlyCents, note: text(formData, "note"), deletedAt: null })
        .where(eq(salaryPeriods.id, existing.id))
        .run();
    } else {
      db.insert(salaryPeriods).values({ employeeId: employee.id, validFrom, grossMonthlyCents, note: text(formData, "note") }).run();
    }
    return saved("Salary change saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveDirectorContract(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    if (employee.kind !== "managing_director") {
      throw new Error("A managing-director service contract belongs to a managing director.");
    }
    const signedOn = requireDate(text(formData, "signedOn"), "The signing date");
    const validFrom = requireDate(text(formData, "validFrom"), "The start of the contract");
    if (signedOn > validFrom) {
      throw new Error("A service contract cannot start before it is signed. A retroactive agreement can be a hidden profit distribution.");
    }
    const endedRaw = text(formData, "endedOn");
    const endedOn = endedRaw ? requireDate(endedRaw, "The end of the contract") : null;
    if (endedOn && endedOn < validFrom) throw new Error("The contract ends before it starts.");
    const grossMonthlyCents = euros(formData, "gross");
    if (grossMonthlyCents === null) throw new Error("Enter the fixed monthly gross. Use 0 while the director takes no salary.");
    const db = getDb();
    const id = optionalId(formData);
    const values = { signedOn, validFrom, endedOn, grossMonthlyCents, notes: text(formData, "notes") };
    if (id) {
      const existing = db
        .select()
        .from(directorContracts)
        .where(and(eq(directorContracts.id, id), eq(directorContracts.employeeId, employee.id), isNull(directorContracts.deletedAt)))
        .get();
      if (!existing) throw new Error("Service contract not found.");
      db.update(directorContracts).set(values).where(eq(directorContracts.id, id)).run();
      return saved("Managing-director service contract saved.");
    }
    db.insert(directorContracts).values({ ...values, companyId: requireCompany().id, employeeId: employee.id, createdAt: new Date().toISOString() }).run();
    return saved("Managing-director service contract saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveFounderHealth(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    if (employee.kind !== "managing_director") {
      throw new Error("Health cover of a founder belongs to a managing director.");
    }
    const kind = oneOf(text(formData, "kind"), FOUNDER_HEALTH_KIND, "Health cover");
    const startsOn = requireDate(text(formData, "startsOn"), "The cover start");
    const premium = euros(formData, "premium");
    if (premium === null || premium < 0) throw new Error("Enter the monthly premium. Use 0 if it is not known.");
    const statusOnRaw = text(formData, "statusOn");
    const statusOn = statusOnRaw ? requireDate(statusOnRaw, "The status procedure") : null;
    const values = {
      kind,
      provider: text(formData, "provider"),
      monthlyPremiumCents: premium,
      startsOn,
      statusProcedure: oneOf(text(formData, "statusProcedure") || "not_required", STATUS_PROCEDURE, "Status procedure"),
      statusOn,
      statusOutcome: oneOf(text(formData, "statusOutcome") || "open", STATUS_OUTCOME, "Status outcome"),
      notes: text(formData, "notes"),
    };
    const db = getDb();
    const company = requireCompany();
    const existing = db
      .select()
      .from(founderHealth)
      .where(and(eq(founderHealth.employeeId, employee.id), eq(founderHealth.companyId, company.id)))
      .get();
    if (existing) {
      db.update(founderHealth).set({ ...values, deletedAt: null }).where(eq(founderHealth.id, existing.id)).run();
      return saved("Founder health cover saved.");
    }
    db.insert(founderHealth).values({ ...values, companyId: company.id, employeeId: employee.id, createdAt: new Date().toISOString() }).run();
    return saved("Founder health cover saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteFounderHealth(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    const db = getDb();
    const row = db
      .select()
      .from(founderHealth)
      .where(
        and(
          eq(founderHealth.employeeId, employee.id),
          eq(founderHealth.companyId, requireCompany().id),
          isNull(founderHealth.deletedAt),
        ),
      )
      .get();
    if (!row) throw new Error("Founder health cover not found.");
    db.update(founderHealth).set({ deletedAt: new Date().toISOString() }).where(eq(founderHealth.id, row.id)).run();
    await rememberDeletion("founder_health", row.id);
    return saved("Founder health cover removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteDirectorContract(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    const id = requiredId(formData);
    getDb()
      .update(directorContracts)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(directorContracts.id, id), eq(directorContracts.employeeId, employee.id), eq(directorContracts.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("director_contract", id);
    return saved("Service contract removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteSalaryPeriod(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    const id = requiredId(formData);
    getDb()
      .update(salaryPeriods)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(salaryPeriods.id, id), eq(salaryPeriods.employeeId, employee.id)))
      .run();
    await rememberDeletion("salary_change", id);
    return saved("Salary change removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function addAbsence(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employeeId = requiredId(formData, "employeeId");
    const employee = getDb().select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.companyId, requireCompany().id))).get();
    if (!employee) throw new Error("Person not found.");
    const startDate = requireDate(text(formData, "startDate"), "The start");
    const endDate = requireDate(text(formData, "endDate"), "The end");
    if (endDate < startDate) throw new Error("The end date is before the start date.");
    getDb()
      .insert(absences)
      .values({
        employeeId,
        startDate,
        endDate,
        kind: oneOf(text(formData, "kind"), ABSENCE_KIND, "Absence"),
        status: oneOf(text(formData, "status"), ABSENCE_STATUS, "Status"),
        notes: text(formData, "notes"),
      })
      .run();
    return saved("Absence saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteAbsence(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const absence = db
      .select()
      .from(absences)
      .where(and(eq(absences.id, id), isNull(absences.deletedAt)))
      .get();
    if (!absence) throw new Error("Absence not found.");
    const employee = db.select().from(employees).where(and(eq(employees.id, absence.employeeId), eq(employees.companyId, requireCompany().id))).get();
    if (!employee) throw new Error("Absence not found.");
    db.update(absences).set({ deletedAt: new Date().toISOString() }).where(eq(absences.id, id)).run();
    await rememberDeletion("absence", id);
    return saved("Absence removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function postPayroll(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employeeId = requiredId(formData, "employeeId");
    const db = getDb();
    const company = requireCompany();
    const employee = db.select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.companyId, company.id))).get();
    if (!employee) throw new Error("Person not found.");
    const month = text(formData, "month");
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Choose the payroll month.");
    const payDate = requireDate(text(formData, "payDate"), "The pay date");
    const gross = text(formData, "gross") ? euros(formData, "gross") : salaryForMonth(listSalaryPeriods(employeeId), employee.grossMonthlyCents, month);
    if (!gross) throw new Error("Enter the monthly gross.");
    const sourceId = payrollSourceId(employeeId, month);
    const duplicate = db.select().from(journalEntries).where(and(eq(journalEntries.companyId, company.id), eq(journalEntries.source, "payroll"), eq(journalEntries.sourceId, sourceId))).get();
    if (duplicate) throw new Error("Payroll for this person and month is already posted.");
    const estimate = estimateContributions(socialInput(employee, company, gross));
    let wageTax = 0;
    if (estimate.regime !== "minijob") {
      if (!text(formData, "wageTax")) throw new Error("Enter the wage tax from the Lohnabrechnung. Use 0 if none was withheld.");
      const parsed = euros(formData, "wageTax");
      if (parsed === null) throw new Error("Wage tax is not a valid amount.");
      wageTax = parsed;
    }
    const amounts = payrollAmounts(estimate, wageTax);
    const payableAccount = employee.kind === "managing_director" && employee.shareholderId !== null ? ACCOUNTS.shareholdersPayable : undefined;
    postJournal(db, {
      companyId: company.id,
      date: payDate,
      memo: `Payroll ${employee.lastName} ${month}`,
      source: "payroll",
      sourceId,
      lines: buildPayroll({ ...amounts, grossCents: gross, payNow: checked(formData, "payNow"), payableAccount }),
    });
    return saved(payableAccount
      ? `Payroll for ${month} posted. The net pay is a liability to the shareholder until it is paid out. Wage tax was entered, not calculated.`
      : `Payroll for ${month} posted. Wage tax was entered, not calculated.`);
  } catch (error) {
    return failed(error);
  }
}

export async function payShareholder(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const employee = requireEmployee(formData);
    if (employee.shareholderId === null) throw new Error("Link this person to a shareholder record first.");
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the amount to pay out.");
    const balance = signedAccount(accountBalances(), ACCOUNTS.shareholdersPayable);
    if (amountCents > balance) throw new Error("The payout is larger than the shareholder payable.");
    const db = getDb();
    postJournal(db, {
      companyId: requireCompany().id,
      date: requireDate(text(formData, "date"), "The payout"),
      memo: text(formData, "memo") || `Auszahlung an ${employee.firstName} ${employee.lastName}`,
      source: "shareholder-payout",
      sourceId: null,
      lines: buildShareholderPayout(amountCents),
    });
    return saved("Payout posted. It clears the shareholder payable, not the salary expense.");
  } catch (error) {
    return failed(error);
  }
}

export async function payProfitDistribution(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    if (!checked(formData, "resolved")) throw new Error("A profit distribution needs a shareholder resolution. Confirm that it is on file.");
    const amountCents = euros(formData, "amount");
    if (!amountCents) throw new Error("Enter the distribution amount.");
    const retained = signedAccount(accountBalances(), ACCOUNTS.retained);
    if (amountCents > retained) throw new Error("The distribution is larger than the retained profit.");
    const db = getDb();
    postJournal(db, {
      companyId: requireCompany().id,
      date: requireDate(text(formData, "date"), "The distribution"),
      memo: text(formData, "memo") || "Gewinnausschüttung",
      source: "distribution",
      sourceId: null,
      lines: buildProfitDistribution(amountCents),
    });
    return saved("Profit distribution posted as a use of retained profit. It is not a salary and not an operating expense.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveProject(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const name = text(formData, "name");
    if (!name) throw new Error("The project needs a name.");
    const status = oneOf(text(formData, "status") || "active", PROJECT_STATUS, "Project status");
    const startedOn = requireDate(text(formData, "startedOn"), "The project start");
    const endedRaw = text(formData, "endedOn");
    const endedOn = status === "done" ? endedRaw ? requireDate(endedRaw, "The project end") : todayIso() : endedRaw ? requireDate(endedRaw, "The project end") : null;
    if (endedOn && endedOn < startedOn) throw new Error("The project end is before its start.");
    const db = getDb();
    const company = requireCompany();
    const customerId = optionalId(formData, "customerId");
    if (customerId && !db.select().from(customers).where(and(eq(customers.id, customerId), eq(customers.companyId, company.id))).get()) {
      throw new Error("Customer not found.");
    }
    const values = { name, status, startedOn, endedOn, customerId, notes: text(formData, "notes"), hourlyRateCents: optionalEuros(formData, "hourlyRate", "The project hourly rate") };
    const id = optionalId(formData);
    if (id) {
      const existing = db
        .select()
        .from(projects)
        .where(and(eq(projects.id, id), eq(projects.companyId, company.id), isNull(projects.deletedAt)))
        .get();
      if (!existing) throw new Error("Project not found.");
      db.update(projects).set(values).where(eq(projects.id, id)).run();
      return saved("Project saved.");
    }
    db.insert(projects).values({ ...values, companyId: company.id }).run();
    return saved("Project added.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteProject(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(projects)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(projects.id, id), eq(projects.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("project", id);
    return saved("Project removed. Recorded time stays and is shown without a project.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveMilestone(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const title = text(formData, "title");
    if (!title) throw new Error("The milestone needs a title.");
    const status = oneOf(text(formData, "status") || "planned", MILESTONE_STATUS, "Milestone status");
    const category = oneOf(text(formData, "category") || "other", MILESTONE_CATEGORY, "Milestone category");
    const targetDate = requireDate(text(formData, "targetDate"), "The target date");
    const rawProgress = wholeNumber(formData, "progress");
    const progress = status === "achieved" ? 100 : clampProgress(rawProgress ?? 0);
    const db = getDb();
    const companyIds = [...new Set(formData.getAll("companyIds").flatMap((value) => {
      const id = Number(String(value));
      return Number.isInteger(id) && id > 0 ? [id] : [];
    }))];
    for (const companyId of companyIds) {
      if (!db.select().from(companies).where(eq(companies.id, companyId)).get()) throw new Error("Company not found.");
    }
    const values = { title, description: text(formData, "description"), category, status, targetDate, progress };
    const id = optionalId(formData);
    db.transaction(() => {
      let milestoneId = id ?? 0;
      if (id) {
        if (!db.select().from(milestones).where(and(eq(milestones.id, id), isNull(milestones.deletedAt))).get()) throw new Error("Milestone not found.");
        db.update(milestones).set(values).where(eq(milestones.id, id)).run();
      } else {
        milestoneId = Number(db.insert(milestones).values({ ...values, createdAt: new Date().toISOString() }).run().lastInsertRowid);
      }
      db.delete(milestoneCompanies).where(eq(milestoneCompanies.milestoneId, milestoneId)).run();
      for (const companyId of companyIds) {
        db.insert(milestoneCompanies).values({ milestoneId, companyId }).run();
      }
    });
    return saved(id ? "Milestone saved." : "Milestone added.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteMilestone(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(milestones)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(milestones.id, id), isNull(milestones.deletedAt)))
      .run();
    await rememberDeletion("milestone", id);
    return saved("Milestone removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveTask(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const title = text(formData, "title");
    if (!title) throw new Error("The task needs a title.");
    const dueRaw = text(formData, "dueDate");
    const db = getDb();
    const company = requireCompany();
    const projectId = optionalId(formData, "projectId");
    if (projectId && !db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, company.id), isNull(projects.deletedAt))).get()) {
      throw new Error("Project not found.");
    }
    const status = oneOf(text(formData, "status") || "open", TASK_STATUS, "Status");
    db.insert(tasks)
      .values({
        companyId: company.id,
        title,
        notes: text(formData, "notes"),
        dueDate: dueRaw ? requireDate(dueRaw, "The due date") : null,
        status,
        area: text(formData, "area") || "general",
        projectId,
        taskType: oneOf(text(formData, "taskType") || "other", TASK_TYPES, "Task type"),
        deliverable: checked(formData, "deliverable"),
        completedAt: status === "done" ? todayIso() : null,
      })
      .run();
    return saved("Task added.");
  } catch (error) {
    return failed(error);
  }
}

export async function toggleTask(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const task = db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.companyId, requireCompany().id), isNull(tasks.deletedAt)))
      .get();
    if (!task) throw new Error("Task not found.");
    const status = task.status === "open" ? "doing" : task.status === "doing" ? "done" : "open";
    db.update(tasks).set({ status, completedAt: status === "done" ? (task.completedAt ?? todayIso()) : null }).where(eq(tasks.id, id)).run();
    return saved("Task updated.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteTask(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(tasks)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(tasks.id, id), eq(tasks.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("task", id);
    return saved("Task removed.");
  } catch (error) {
    return failed(error);
  }
}

type TimeActivityWriter = Pick<ReturnType<typeof getDb>, "delete" | "insert">;

function writeTimeActivities(db: TimeActivityWriter, entryId: number, activities: readonly string[]): void {
  db.delete(timeEntryActivities).where(eq(timeEntryActivities.timeEntryId, entryId)).run();
  activities.forEach((description, index) => {
    db.insert(timeEntryActivities).values({ timeEntryId: entryId, position: index, description }).run();
  });
}

function timeActivitiesFrom(formData: FormData): string[] {
  // The screen posts one field per activity, so each textarea is one line item.
  const activities = formData
    .getAll("activities")
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0);
  const problem = timeActivitiesProblem(activities);
  if (problem) throw new Error(problem);
  return activities;
}

/**
 * One time entry names either an employee or an external contact. The screen
 * sends `personRef`; the older `employeeId` field still works for callers that
 * only know employees.
 */
function timePersonIds(formData: FormData, companyId: number): { employeeId: number | null; contactId: number | null } {
  const db = getDb();
  const reference = text(formData, "personRef");
  if (reference) {
    const person = parseTimePersonRef(reference);
    if (!person) throw new Error("Person not found.");
    if (person.kind === "employee") {
      const employee = db.select().from(employees).where(and(eq(employees.id, person.id), eq(employees.companyId, companyId))).get();
      if (!employee) throw new Error("Person not found.");
      return { employeeId: person.id, contactId: null };
    }
    const contact = db.select().from(contacts).where(and(eq(contacts.id, person.id), eq(contacts.companyId, companyId), isNull(contacts.deletedAt))).get();
    if (!contact) throw new Error("Contact not found.");
    return { employeeId: null, contactId: person.id };
  }
  const employeeId = optionalId(formData, "employeeId");
  const contactId = optionalId(formData, "contactId");
  if (employeeId && contactId) throw new Error("Choose either a person or a contact, not both.");
  if (employeeId && !db.select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.companyId, companyId))).get()) {
    throw new Error("Person not found.");
  }
  if (contactId && !db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.companyId, companyId), isNull(contacts.deletedAt))).get()) {
    throw new Error("Contact not found.");
  }
  return { employeeId, contactId };
}

export async function saveTime(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const entryDate = requireDate(text(formData, "entryDate"), "The day");
    const breakRaw = text(formData, "breakMinutes");
    const breakMinutes = breakRaw ? wholeNumber(formData, "breakMinutes") : 0;
    if (breakMinutes === null) throw new Error("Break is a number of minutes.");
    const minutes = durationMinutes(text(formData, "startedAt"), text(formData, "endedAt"), breakMinutes);
    const warnings = timeWarnings(minutes, breakMinutes);
    const stop = warnings.find((warning) => warning.level === "stop");
    if (stop) throw new Error(stop.message);
    const db = getDb();
    const company = requireCompany();
    const person = timePersonIds(formData, company.id);
    const taskId = optionalId(formData, "taskId");
    const task = taskId ? db.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.companyId, company.id), isNull(tasks.deletedAt))).get() : null;
    if (taskId && !task) throw new Error("Task not found.");
    const projectId = task?.projectId ?? optionalId(formData, "projectId") ?? null;
    if (projectId && !db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, company.id), isNull(projects.deletedAt))).get()) throw new Error("Project not found.");
    const taskType = text(formData, "taskType") ? oneOf(text(formData, "taskType"), TASK_TYPES, "Task type") : task?.taskType ?? "other";
    const activities = timeActivitiesFrom(formData);
    const created = db.insert(timeEntries)
      .values({
        companyId: company.id,
        entryDate,
        startedAt: text(formData, "startedAt"),
        endedAt: text(formData, "endedAt"),
        breakMinutes,
        memo: text(formData, "memo"),
        taskId,
        projectId,
        employeeId: person.employeeId,
        contactId: person.contactId,
        billable: checked(formData, "billable"),
        taskType,
        hourlyRateCents: optionalEuros(formData, "hourlyRate", "The entry hourly rate"),
      })
      .run();
    writeTimeActivities(db, Number(created.lastInsertRowid), activities);
    const watch = warnings.map((warning) => warning.message).join(" ");
    return saved(watch ? `Time saved. ${watch}` : "Time saved.");
  } catch (error) {
    return failed(error);
  }
}

/** Replaces the activity lines and the internal note on an existing entry. */
export async function saveTimeDetails(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const entry = db
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.id, id), eq(timeEntries.companyId, requireCompany().id), isNull(timeEntries.deletedAt)))
      .get();
    if (!entry) throw new Error("Time entry not found.");
    const activities = timeActivitiesFrom(formData);
    db.transaction((tx) => {
      tx.update(timeEntries).set({ memo: text(formData, "memo") }).where(eq(timeEntries.id, id)).run();
      writeTimeActivities(tx, id, activities);
    });
    return saved("Time entry saved.");
  } catch (error) {
    return failed(error);
  }
}

/** Replaces the person on an existing entry, with nobody as the empty choice. */
export async function saveTimePerson(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const company = requireCompany();
    const entry = db
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.id, id), eq(timeEntries.companyId, company.id), isNull(timeEntries.deletedAt)))
      .get();
    if (!entry) throw new Error("Time entry not found.");
    const person = timePersonIds(formData, company.id);
    db.update(timeEntries)
      .set({ employeeId: person.employeeId, contactId: person.contactId })
      .where(eq(timeEntries.id, id))
      .run();
    return saved(!person.employeeId && !person.contactId ? "Person removed." : "Person saved.");
  } catch (error) {
    return failed(error);
  }
}

/** Sets or clears the rate that overrides the inherited one on this entry. */
export async function saveTimeRate(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const entry = db.select().from(timeEntries).where(and(eq(timeEntries.id, id), eq(timeEntries.companyId, requireCompany().id))).get();
    if (!entry) throw new Error("Time entry not found.");
    db.update(timeEntries)
      .set({ hourlyRateCents: optionalEuros(formData, "hourlyRate", "The entry hourly rate") })
      .where(eq(timeEntries.id, id))
      .run();
    return saved("Hourly rate saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteTime(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(timeEntries)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(timeEntries.id, id), eq(timeEntries.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("time", id);
    return saved("Time entry removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveDocument(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const file = formData.get("file");
    if (!(file instanceof File)) throw new Error("Choose a file.");
    const stored = await saveUpload(file);
    try {
      getDb()
        .insert(documents)
        .values({
          companyId: requireCompany().id,
          title: text(formData, "title") || stored.fileName,
          category: oneOf(text(formData, "category") || "other", DOCUMENT_CATEGORY, "Category"),
          fileName: stored.fileName,
          storedName: stored.storedName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          notes: text(formData, "notes"),
          uploadedAt: new Date().toISOString(),
        })
        .run();
    } catch (error) {
      removeUpload(stored.storedName);
      throw error;
    }
    return saved("Document stored.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteDocument(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const document = db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.companyId, requireCompany().id), isNull(documents.deletedAt)))
      .get();
    if (!document) throw new Error("Document not found.");
    db.update(documents).set({ deletedAt: new Date().toISOString() }).where(eq(documents.id, id)).run();
    await rememberDeletion("document", id);
    return saved("Document removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function setObligation(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const key = text(formData, "key");
    if (!/^[\w-]+$/.test(key) || key.length > 80) throw new Error("Unknown obligation.");
    const status = oneOf(text(formData, "status"), ["open", "done", "skipped"] as const, "Status");
    const updatedAt = new Date().toISOString();
    const companyId = requireCompany().id;
    getDb()
      .insert(obligationStates)
      .values({ companyId, key, status, note: "", updatedAt })
      .onConflictDoUpdate({ target: [obligationStates.companyId, obligationStates.key], set: { status, updatedAt } })
      .run();
    return saved("Date updated.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveDeadline(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const title = text(formData, "title");
    if (!title) throw new Error("The deadline needs a title.");
    getDb()
      .insert(customDeadlines)
      .values({
        companyId: requireCompany().id,
        title,
        category: text(formData, "category") || "general",
        dueDate: requireDate(text(formData, "dueDate"), "The due date"),
        recurrence: oneOf(text(formData, "recurrence") || "none", RECURRENCE, "Repeat"),
        status: "open",
        notes: text(formData, "notes"),
      })
      .run();
    return saved("Deadline added.");
  } catch (error) {
    return failed(error);
  }
}

export async function completeDeadline(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const row = db
      .select()
      .from(customDeadlines)
      .where(and(eq(customDeadlines.id, id), eq(customDeadlines.companyId, requireCompany().id), isNull(customDeadlines.deletedAt)))
      .get();
    if (!row) throw new Error("Deadline not found.");
    const recurrence = oneOf(row.recurrence, RECURRENCE, "Repeat");
    if (recurrence === "none") {
      db.update(customDeadlines).set({ status: "done" }).where(eq(customDeadlines.id, id)).run();
      return saved("Marked done.");
    }
    const next = nextDueDate(row.dueDate, recurrence as Recurrence);
    if (!next) throw new Error("No next date.");
    db.update(customDeadlines).set({ dueDate: next, status: "open" }).where(eq(customDeadlines.id, id)).run();
    return saved(`Next due date is ${formatDate(next)}.`);
  } catch (error) {
    return failed(error);
  }
}

export async function deleteDeadline(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    getDb()
      .update(customDeadlines)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(customDeadlines.id, id), eq(customDeadlines.companyId, requireCompany().id)))
      .run();
    await rememberDeletion("deadline", id);
    return saved("Deadline removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function toggleCompliance(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const db = getDb();
    const item = db.select().from(complianceItems).where(and(eq(complianceItems.id, id), eq(complianceItems.companyId, requireCompany().id))).get();
    if (!item) throw new Error("Item not found.");
    db.update(complianceItems).set({ done: !item.done }).where(eq(complianceItems.id, id)).run();
    return saved(item.done ? "Marked open." : "Marked done.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveResolution(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const title = text(formData, "title");
    const body = text(formData, "body");
    if (!title || !body) throw new Error("A resolution needs a title and the decision.");
    const db = getDb();
    const company = requireCompany();
    const employeeId = optionalId(formData, "employeeId");
    if (employeeId && !db.select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.companyId, company.id))).get()) {
      throw new Error("Person not found.");
    }
    db.insert(resolutions)
      .values({
        companyId: company.id,
        employeeId,
        resolvedOn: requireDate(text(formData, "resolvedOn"), "The resolution"),
        title,
        kind: oneOf(text(formData, "kind") || "other", RESOLUTION_KIND, "Kind"),
        body,
        summary: text(formData, "summary"),
      })
      .run();
    return saved("Resolution recorded. This is your note of the decision, not a generated document.");
  } catch (error) {
    return failed(error);
  }
}

export async function prepareTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const year = wholeNumber(formData, "year");
    if (!year) throw new Error("Choose a year.");
    const filing = createFiling({
      kind: text(formData, "kind"),
      year,
      periodKey: text(formData, "periodKey"),
    });
    return go(`/tax/${filing.id}`);
  } catch (error) {
    return failed(error);
  }
}

export async function calculateTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    calculateFiling(requiredId(formData));
    return saved("Tax return calculated from the books.");
  } catch (error) {
    return failed(error);
  }
}

export async function checkTaxFilingAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const { checks } = checkFiling(requiredId(formData));
    const blocks = checks.filter((check) => check.severity === "block").length;
    const warnings = checks.filter((check) => check.severity === "warn").length;
    return saved(`Check complete: ${blocks} blocking, ${warnings} warnings.`);
  } catch (error) {
    return failed(error);
  }
}

export async function releaseTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    releaseFiling(requiredId(formData), checked(formData, "confirmWarnings"));
    return saved("Tax return released. The figures are now frozen.");
  } catch (error) {
    return failed(error);
  }
}

export async function reopenTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    reopenFiling(requiredId(formData));
    return saved("Tax return reopened.");
  } catch (error) {
    return failed(error);
  }
}

export async function submitTaxFilingManually(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const protocol = formData.get("protocol");
    await submitFilingManually(requiredId(formData), {
      ticket: text(formData, "ticket"),
      submittedOn: requireDate(text(formData, "submittedOn"), "The submission"),
      confirmed: checked(formData, "confirmed"),
      protocol: protocol instanceof File ? protocol : null,
    });
    return saved("Manual submission recorded. The statutory date is marked done.");
  } catch (error) {
    return failed(error);
  }
}

export async function correctTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const correction = createFilingCorrection(requiredId(formData));
    return go(`/tax/${correction.id}`);
  } catch (error) {
    return failed(error);
  }
}

export async function deleteTaxFiling(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const year = removeFiling(requiredId(formData));
    return go(`/tax?year=${year}`);
  } catch (error) {
    return failed(error);
  }
}

export async function saveTaxFilingNote(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    writeFilingNote(requiredId(formData), text(formData, "notes"));
    return saved("Note saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveElsterSettings(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    writeElsterSettings({
      environment: oneOf(text(formData, "environment") || "test", ["test", "production"] as const, "Environment"),
      herstellerId: text(formData, "herstellerId"),
      softwareName: text(formData, "softwareName"),
      privacyAcknowledged: checked(formData, "privacyAcknowledged"),
    });
    return saved("ELSTER settings saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function restoreDeletedRecord(kind: string, id: number): Promise<RestoreResult> {
  if (!isTrashKind(kind)) return { ok: false, error: "That entry was not found." };
  const result = restoreDeleted(kind, id);
  if (result.ok) {
    const last = await readLastDeletion();
    if (last && last.kind === kind && last.id === id) await clearLastDeletion();
    revalidatePath("/", "layout");
  }
  return result;
}

export async function restoreLastDeletion(): Promise<RestoreResult> {
  const last = await readLastDeletion();
  if (!last) return { ok: false, error: "That entry was not found." };
  const result = restoreDeleted(last.kind, last.id);
  if (result.ok) {
    await clearLastDeletion();
    revalidatePath("/", "layout");
  }
  return result;
}

export async function dismissLastDeletion(): Promise<void> {
  await clearLastDeletion();
  revalidatePath("/", "layout");
}

// ------------------------------------------------------------------ vault

function selectedIds(formData: FormData, name: string): number[] {
  return formData
    .getAll(name)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 1);
}

export async function saveVaultEntry(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const db = getDb();
    const id = optionalId(formData);
    const existing = id ? loadVaultEntry(id) : null;
    if (id && !existing) throw new Error("Credential not found.");
    const label = text(formData, "label");
    const typedSecret = String(formData.get("secret") ?? "");
    const secret = typedSecret || (existing ? decryptLocal(existing.secretCiphertext) : "");
    const problem = credentialProblem(label, secret);
    if (problem) throw new Error(problem);
    const url = text(formData, "url");
    const urlProblem = credentialUrlProblem(url);
    if (urlProblem) throw new Error(urlProblem);
    const projectId = formData.has("projectId") ? optionalId(formData, "projectId") : existing?.projectId ?? null;
    if (projectId !== null && !db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, company.id), isNull(projects.deletedAt))).get()) {
      throw new Error("Project not found.");
    }
    const now = new Date().toISOString();
    const values = {
      projectId,
      label,
      username: text(formData, "username"),
      secretCiphertext: typedSecret ? encryptLocal(typedSecret) : existing!.secretCiphertext,
      secretHint: typedSecret ? credentialHint(typedSecret) : existing!.secretHint,
      url,
      notes: text(formData, "notes"),
      updatedAt: now,
    };
    if (existing) {
      db.update(vaultEntries).set(values).where(eq(vaultEntries.id, existing.id)).run();
      return saved("Credential saved.");
    }
    db.insert(vaultEntries).values({ companyId: company.id, createdAt: now, ...values }).run();
    return saved("Credential stored.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteVaultEntry(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    // A secret is hard-deleted, like a bank connection: keeping a ciphertext in
    // the trash only widens the window in which it has to stay protected.
    getDb()
      .delete(vaultEntries)
      .where(and(eq(vaultEntries.id, id), eq(vaultEntries.companyId, requireCompany().id)))
      .run();
    return saved("Credential removed.");
  } catch (error) {
    return failed(error);
  }
}

/** The only path that returns a plaintext secret. It is never part of a list view. */
export async function revealVaultSecret(id: number): Promise<string> {
  const entry = loadVaultEntry(id);
  if (!entry) throw new Error("Credential not found.");
  return decryptLocal(entry.secretCiphertext);
}

// --------------------------------------------------------------- handovers

function handoverRow(id: number) {
  const handover = loadHandover(id);
  if (!handover) throw new Error("Handover not found.");
  return handover;
}

function requireEditableHandover(id: number) {
  const handover = handoverRow(id);
  if (!isHandoverEditable(handover.status as HandoverStatus)) throw new Error("An archived handover is read-only.");
  return handover;
}

function recordHandoverEvent(
  handoverId: number,
  type: string,
  fromStatus: string,
  toStatus: string,
  detail: Record<string, unknown> = {},
): void {
  getDb()
    .insert(handoverEvents)
    .values({
      handoverId,
      at: new Date().toISOString(),
      type,
      actor: "desk",
      fromStatus,
      toStatus,
      detailJson: JSON.stringify(detail),
    })
    .run();
}

function bumpHandover(handoverId: number, now: string): void {
  getDb()
    .update(handovers)
    .set({ updatedAt: now, revision: sql`${handovers.revision} + 1` })
    .where(eq(handovers.id, handoverId))
    .run();
}

export async function saveHandover(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const db = getDb();
    const id = optionalId(formData);
    const title = text(formData, "title");
    if (!title) throw new Error("The collaboration needs a title.");
    const customerId = optionalId(formData, "customerId");
    const customer = customerId === null
      ? null
      : db.select().from(customers).where(and(eq(customers.id, customerId), eq(customers.companyId, company.id))).get();
    if (customerId !== null && !customer) throw new Error("Customer not found.");
    const now = new Date().toISOString();
    const values = {
      title,
      customerId,
      recipient: customer?.name ?? text(formData, "recipient"),
      recipientEmail: customer?.email ?? text(formData, "recipientEmail"),
      note: text(formData, "note"),
      updatedAt: now,
    };
    if (id) {
      const existing = requireEditableHandover(id);
      if (existing.companyId !== company.id) throw new Error("Handover not found.");
      db.update(handovers)
        .set({ ...values, revision: sql`${handovers.revision} + 1` })
        .where(eq(handovers.id, id))
        .run();
      recordHandoverEvent(id, "updated", existing.status, existing.status);
      return saved("Collaboration saved.");
    }
    const handoverId = Number(
      db.insert(handovers).values({
        companyId: company.id,
        customerId,
        title,
        recipient: customer?.name ?? text(formData, "recipient"),
        recipientEmail: customer?.email ?? text(formData, "recipientEmail"),
        note: text(formData, "note"),
        status: "active",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      }).run().lastInsertRowid,
    );
    recordHandoverEvent(handoverId, "created", "", "active", { customerId });
    return saved("Collaboration created. Add projects and documents next.");
  } catch (error) {
    return failed(error);
  }
}

export async function deleteHandover(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const handover = handoverRow(id);
    if (handover.companyId !== requireCompany().id) throw new Error("Handover not found.");
    getDb().delete(handovers).where(eq(handovers.id, id)).run();
    return saved("Collaboration removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function saveHandoverScope(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const company = requireCompany();
    const db = getDb();
    const id = requiredId(formData);
    const handover = requireEditableHandover(id);
    if (handover.companyId !== company.id) throw new Error("Handover not found.");
    const selectedProjectIds = selectedIds(formData, "project");
    const selectedInvoices = selectedIds(formData, "invoice");
    const selectedDocuments = selectedIds(formData, "document");
    const selectedCredentials = selectedIds(formData, "credential");

    const projectRows = selectedProjectIds.map((projectId) =>
      db.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.companyId, company.id), isNull(projects.deletedAt))).get(),
    );
    for (const row of projectRows) if (!row) throw new Error("A selected project was not found.");
    const selectedProjectSet = new Set(selectedProjectIds);

    const placements = new Map<number, number | null>();
    for (const documentId of selectedDocuments) {
      const raw = text(formData, `placement:${documentId}`);
      if (!raw) {
        placements.set(documentId, null);
        continue;
      }
      const projectId = Number(raw);
      if (!Number.isInteger(projectId) || !selectedProjectSet.has(projectId)) {
        throw new Error("A document placement belongs to an unselected project.");
      }
      placements.set(documentId, projectId);
    }

    const invoiceRows = selectedInvoices.map((invoiceId) =>
      db
        .select({ invoice: invoices, customerName: customers.name })
        .from(invoices)
        .innerJoin(customers, eq(customers.id, invoices.customerId))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.companyId, company.id), isNull(invoices.deletedAt)))
        .get(),
    );
    for (const row of invoiceRows) if (!row) throw new Error("A selected invoice was not found.");
    const documentRows = selectedDocuments.map((documentId) =>
      db.select().from(documents).where(and(eq(documents.id, documentId), eq(documents.companyId, company.id), isNull(documents.deletedAt))).get(),
    );
    for (const row of documentRows) if (!row) throw new Error("A selected document was not found.");
    const credentialRows = selectedCredentials.map((credentialId) =>
      db.select().from(vaultEntries).where(and(eq(vaultEntries.id, credentialId), eq(vaultEntries.companyId, company.id), isNull(vaultEntries.deletedAt))).get(),
    );
    for (const row of credentialRows) if (!row) throw new Error("A selected credential was not found.");

    const now = new Date().toISOString();
    db.transaction((tx) => {
      tx.delete(handoverProjects).where(eq(handoverProjects.handoverId, id)).run();
      selectedProjectIds.forEach((projectId, index) => {
        tx.insert(handoverProjects).values({ handoverId: id, projectId, sortOrder: index }).run();
      });
      tx.delete(handoverItems)
        .where(and(eq(handoverItems.handoverId, id), inArray(handoverItems.kind, ["project", "task", "invoice", "document", "credential"])))
        .run();
      let order = 0;
      projectRows.forEach((row) => {
        if (!row) return;
        tx.insert(handoverItems).values({
          handoverId: id,
          kind: "project",
          refId: row.id,
          projectId: row.id,
          label: row.name,
          detail: "Project",
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      });
      projectRows.forEach((project) => {
        if (!project) return;
        const projectTasks = tx
          .select()
          .from(tasks)
          .where(and(eq(tasks.companyId, company.id), eq(tasks.projectId, project.id), isNull(tasks.deletedAt)))
          .all();
        projectTasks.forEach((task) => {
          tx.insert(handoverItems).values({
            handoverId: id,
            kind: "task",
            refId: task.id,
            projectId: project.id,
            label: task.title,
            detail: task.deliverable ? "deliverable" : task.status,
            included: true,
            sortOrder: order++,
            createdAt: now,
          }).run();
        });
      });
      invoiceRows.forEach((row) => {
        if (!row) return;
        tx.insert(handoverItems).values({
          handoverId: id,
          kind: "invoice",
          refId: row.invoice.id,
          projectId: null,
          label: row.invoice.number ?? `#${row.invoice.id}`,
          detail: row.customerName,
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      });
      documentRows.forEach((row) => {
        if (!row) return;
        tx.insert(handoverItems).values({
          handoverId: id,
          kind: "document",
          refId: row.id,
          projectId: placements.get(row.id) ?? null,
          label: row.title,
          detail: `${Math.ceil(row.sizeBytes / 1024)} KB`,
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      });
      credentialRows.forEach((row) => {
        if (!row) return;
        tx.insert(handoverItems).values({
          handoverId: id,
          kind: "credential",
          refId: row.id,
          projectId: null,
          label: row.label,
          detail: row.username,
          included: true,
          sortOrder: order++,
          createdAt: now,
        }).run();
      });
      tx.update(handovers)
        .set({ updatedAt: now, revision: sql`${handovers.revision} + 1` })
        .where(eq(handovers.id, id))
        .run();
    });
    recordHandoverEvent(id, "scope", handover.status, handover.status, {
      projects: projectRows.length,
      invoices: invoiceRows.length,
      documents: documentRows.length,
      credentials: credentialRows.length,
    });
    return saved("Collaboration scope saved.");
  } catch (error) {
    return failed(error);
  }
}

export async function addHandoverNote(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const handover = requireEditableHandover(id);
    const title = text(formData, "title");
    const body = text(formData, "body");
    if (!title) throw new Error("The note needs a title.");
    if (!body) throw new Error("The note is empty.");
    const now = new Date().toISOString();
    const maxOrder = getDb()
      .select({ sortOrder: handoverItems.sortOrder })
      .from(handoverItems)
      .where(eq(handoverItems.handoverId, id))
      .all()
      .reduce((max, row) => Math.max(max, row.sortOrder), 0);
    getDb().insert(handoverItems).values({
      handoverId: id,
      kind: "note",
      refId: null,
      projectId: null,
      label: title,
      body: body.slice(0, 100_000),
      included: true,
      sortOrder: maxOrder + 1,
      createdAt: now,
    }).run();
    bumpHandover(id, now);
    recordHandoverEvent(id, "note", handover.status, handover.status, { title });
    return saved("Note added.");
  } catch (error) {
    return failed(error);
  }
}

export async function addHandoverUpdate(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const handover = requireEditableHandover(id);
    const title = text(formData, "title");
    const body = text(formData, "body");
    if (!title) throw new Error("The update needs a title.");
    const projectId = optionalId(formData, "projectId");
    if (projectId !== null && !getDb().select().from(handoverProjects).where(and(eq(handoverProjects.handoverId, id), eq(handoverProjects.projectId, projectId))).get()) {
      throw new Error("Project is not part of this collaboration.");
    }
    const now = new Date().toISOString();
    getDb().insert(handoverUpdates).values({
      handoverId: id,
      projectId,
      at: now,
      type: "note",
      title,
      body: body.slice(0, 20_000),
      visible: checked(formData, "visible"),
      createdAt: now,
    }).run();
    bumpHandover(id, now);
    recordHandoverEvent(id, "update", handover.status, handover.status, { title, projectId });
    return saved("Update published.");
  } catch (error) {
    return failed(error);
  }
}

export async function removeHandoverUpdate(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const handoverId = requiredId(formData, "handoverId");
    const updateId = requiredId(formData);
    const handover = requireEditableHandover(handoverId);
    getDb().delete(handoverUpdates).where(and(eq(handoverUpdates.id, updateId), eq(handoverUpdates.handoverId, handoverId))).run();
    bumpHandover(handoverId, new Date().toISOString());
    recordHandoverEvent(handoverId, "update-removed", handover.status, handover.status, { updateId });
    return saved("Update removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function removeHandoverItem(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const handoverId = requiredId(formData, "handoverId");
    const itemId = requiredId(formData);
    const handover = requireEditableHandover(handoverId);
    getDb()
      .delete(handoverItems)
      .where(and(eq(handoverItems.id, itemId), eq(handoverItems.handoverId, handoverId)))
      .run();
    bumpHandover(handoverId, new Date().toISOString());
    recordHandoverEvent(handoverId, "item-removed", handover.status, handover.status, { itemId });
    return saved("Item removed.");
  } catch (error) {
    return failed(error);
  }
}

export async function exportHandoverSnapshot(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    handoverRow(id);
    const passphrase = String(formData.get("passphrase") ?? "");
    const confirm = String(formData.get("passphraseConfirm") ?? "");
    if (passphrase !== confirm) throw new Error("The passphrases do not match.");
    const result = await sealHandoverPackage(id, passphrase);
    return saved(`Snapshot exported (${Math.ceil(result.sizeBytes / 1024)} KB). The collaboration stays editable.`);
  } catch (error) {
    return failed(error);
  }
}

/** Kept for the existing import/export tests and old links. */
export async function sealHandover(state: ActionState, formData: FormData): Promise<ActionState> {
  return exportHandoverSnapshot(state, formData);
}

export async function moveHandover(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const handover = handoverRow(id);
    if (!isHandoverStatus(handover.status)) throw new Error("The handover status is invalid.");
    const target = oneOf(text(formData, "status"), HANDOVER_STATUSES, "Status");
    const problem = handoverTransitionProblem(handover.status, target);
    if (problem) throw new Error(problem);
    const now = new Date().toISOString();
    getDb().update(handovers)
      .set({ status: target, updatedAt: now, revision: sql`${handovers.revision} + 1` })
      .where(eq(handovers.id, id))
      .run();
    recordHandoverEvent(id, target, handover.status, target);
    return saved(`Collaboration marked ${target}.`);
  } catch (error) {
    return failed(error);
  }
}

export async function saveHandoverShare(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = requiredId(formData);
    const handover = handoverRow(id);
    if (handover.companyId !== requireCompany().id) throw new Error("Handover not found.");
    const enabled = checked(formData, "shareEnabled");
    const regenerate = checked(formData, "regenerateToken");
    const removePassphrase = checked(formData, "removePassphrase");
    const passphrase = String(formData.get("passphrase") ?? "");
    const expiresRaw = text(formData, "shareExpiresAt");
    const expiresAt = expiresRaw ? requireDate(expiresRaw, "The share expiry") : null;
    if (passphrase) {
      const problem = passphraseProblem(passphrase);
      if (problem) throw new Error(problem);
    }
    const now = new Date().toISOString();
    let token = handover.shareToken;
    if (enabled && (!token || regenerate)) token = createShareToken();
    let salt = handover.sharePassphraseSalt;
    let hash = handover.sharePassphraseHash;
    if (removePassphrase) {
      salt = "";
      hash = "";
    } else if (passphrase) {
      const hashed = hashPassphrase(passphrase);
      salt = hashed.salt;
      hash = hashed.hash;
    }
    getDb().update(handovers)
      .set({
        shareEnabled: enabled,
        shareToken: token,
        sharePassphraseSalt: salt,
        sharePassphraseHash: hash,
        shareExpiresAt: enabled ? expiresAt : null,
        shareCreatedAt: handover.shareCreatedAt ?? (enabled ? now : null),
        updatedAt: now,
        revision: sql`${handovers.revision} + 1`,
      })
      .where(eq(handovers.id, id))
      .run();
    recordHandoverEvent(id, enabled ? "share-enabled" : "share-disabled", handover.status, handover.status, {
      expiresAt,
      passphrase: Boolean(hash),
    });
    return saved(enabled ? "Customer access saved." : "Customer access disabled.");
  } catch (error) {
    return failed(error);
  }
}

export async function importHandover(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const file = formData.get("package");
    if (!(file instanceof File) || file.size <= 0) throw new Error("Choose a handover package.");
    if (file.size > 128 * 1024 * 1024) throw new Error("Handover packages must be 128 MB or smaller.");
    const passphrase = String(formData.get("passphrase") ?? "");
    const result = importHandoverPackage(await file.text(), passphrase);
    if (checked(formData, "openAfterImport")) go("/handovers");
    return saved(`Handover "${result.title}" imported as a new project.`);
  } catch (error) {
    return failed(error);
  }
}
