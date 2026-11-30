import type { BankAccountRecord, BankTransactionRecord } from "./bank";

/**
 * FinTS/HBCI mapping for German banks (Kreissparkasse, Sparkasse, Volksbank …).
 *
 * The raw values come from the `lib-fints` client. This module keeps the shapes
 * minimal and structural so the mapping stays testable without importing the
 * bank library, and returns the same `BankAccountRecord` / `BankTransactionRecord`
 * shapes the Qonto mapping produces.
 */

/** Kreissparkasse Ludwigsburg (BLZ 60450050). Prefilled when a Sparkasse is connected. */
export const KREISSPARKASSE_LUDWIGSBURG = {
  bankCode: "60450050",
  bic: "SOLADES1LBG",
  name: "Kreissparkasse Ludwigsburg",
  /** PIN/TAN FinTS endpoint of the Sparkassen-Finanzgruppe in Baden-Württemberg. */
  fintsUrl: "https://banking-bw4.s-fints-pt-bw.de/fints30",
} as const;

export type FintsAccountInput = {
  accountNumber: string;
  subAccountId?: string;
  iban?: string;
  bic?: string;
  currency?: string;
  /** `AccountType` enum value from lib-fints, e.g. "CheckingAccount". */
  accountType?: string;
  product?: string;
  holder1?: string;
};

export type FintsBalanceInput = {
  /** Signed balance in euro. */
  balance?: number;
  /** Available amount (balance including credit line) in euro. */
  availableAmount?: number;
  date?: Date;
};

export type FintsTransactionInput = {
  valueDate?: Date;
  entryDate?: Date;
  amount?: number;
  transactionType?: string;
  customerReference?: string;
  bankReference?: string;
  bookingText?: string;
  purpose?: string;
  remoteName?: string;
  remoteAccountNumber?: string;
  remoteIdentifier?: string;
  client?: string;
};

/** Euro amounts from FinTS are decimals; money is stored as integer cents. */
export function fintsEuroToCents(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.round(value * 100);
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** A date-only string in Berlin time, or "" when the date is missing or invalid. */
export function fintsDate(value: Date | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function externalIdOf(account: FintsAccountInput): string {
  return account.subAccountId ? `${account.accountNumber}-${account.subAccountId}` : account.accountNumber;
}

const ACCOUNT_TYPE_NAMES: Record<string, string> = {
  CheckingAccount: "Girokonto",
  SavingsAccount: "Sparkonto",
  FixedDepositAccount: "Festgeld",
  SecuritiesAccount: "Depot",
  LoanMortgageAccount: "Darlehen",
  CreditCardAccount: "Kreditkarte",
  InvestmentCompanyFund: "Fondsdepot",
  HomeSavingsContract: "Bausparvertrag",
  InsurancePolicy: "Versicherung",
  Miscellaneous: "Konto",
};

export function fintsAccountTypeName(accountType: string | null | undefined): string {
  if (!accountType) return "";
  return ACCOUNT_TYPE_NAMES[accountType] ?? "";
}

export function mapFintsAccount(account: FintsAccountInput, balance?: FintsBalanceInput): BankAccountRecord | null {
  if (!account.accountNumber) return null;
  const balanceCents = fintsEuroToCents(balance?.balance);
  const available = fintsEuroToCents(balance?.availableAmount);
  return {
    externalId: externalIdOf(account),
    name:
      (account.product ?? "").trim() ||
      fintsAccountTypeName(account.accountType) ||
      (account.iban ?? "").trim() ||
      account.accountNumber,
    slug: "",
    iban: (account.iban ?? "").trim(),
    bic: (account.bic ?? "").trim(),
    currency: (account.currency ?? "EUR").trim() || "EUR",
    balanceCents,
    authorizedBalanceCents: balance?.availableAmount != null ? available : balanceCents,
    status: "active",
    main: false,
    external: false,
    updatedAt: balance?.date ? balance.date.toISOString() : "",
  };
}

/**
 * FinTS statements carry no unique booking id. A stable id is hashed from the
 * fields that identify one booking, so a re-sync updates the same row instead of
 * duplicating it. Two indistinguishable bookings on the same day share an id,
 * which is acceptable for a read-only list.
 */
export function fintsTransactionId(tx: FintsTransactionInput): string {
  const parts = [
    fintsDate(tx.entryDate),
    fintsDate(tx.valueDate),
    String(fintsEuroToCents(tx.amount)),
    tx.transactionType ?? "",
    tx.bankReference ?? "",
    tx.customerReference ?? "",
    tx.remoteName ?? "",
    tx.remoteIdentifier ?? "",
    tx.client ?? "",
    tx.purpose ?? "",
  ];
  return fnv1aHex(parts.join("\u0001"));
}

export function mapFintsTransaction(tx: FintsTransactionInput): BankTransactionRecord | null {
  const amountCents = fintsEuroToCents(tx.amount);
  const bookedOn = fintsDate(tx.entryDate) || fintsDate(tx.valueDate);
  if (!bookedOn) return null;
  return {
    externalId: fintsTransactionId(tx),
    externalRef: tx.bankReference ?? "",
    status: "completed",
    side: amountCents >= 0 ? "credit" : "debit",
    amountCents,
    currency: "EUR",
    bookedOn,
    emittedAt: "",
    settledAt: fintsDate(tx.valueDate),
    createdAt: "",
    updatedAt: "",
    label: tx.bookingText ?? "",
    counterpartyName: (tx.remoteName ?? tx.remoteIdentifier ?? tx.client ?? "").trim(),
    reference: tx.customerReference ?? "",
    note: tx.purpose ?? "",
    operationType: tx.transactionType ?? "",
    subjectType: "",
    category: "",
    cashflowCategory: "",
    cashflowSubcategory: "",
    vatAmountCents: null,
    vatRateBps: null,
    cardLastDigits: "",
    counterpartyIban: "",
    counterpartyBic: "",
    attachmentCount: 0,
  };
}

/**
 * The first sync reads one year; later syncs overlap by one day so late
 * bookings are not missed. The returned dates bound the statement requests.
 */
export function fintsSyncWindow(lastSyncedAt: string | null, now = new Date()): { from: Date; to: Date } {
  const to = new Date(now.getTime());
  const initial = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
  if (!lastSyncedAt) return { from: initial, to };
  const watermark = Date.parse(lastSyncedAt);
  if (Number.isNaN(watermark)) return { from: initial, to };
  return { from: new Date(watermark - 24 * 60 * 60 * 1000), to };
}
