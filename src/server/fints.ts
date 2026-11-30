import "server-only";
import { FinTSClient, FinTSConfig } from "lib-fints";
import type { BankAccount, BankingInformation, Transaction } from "lib-fints";
import { mapFintsAccount, mapFintsTransaction } from "@/domain/fints";
import type { BankAccountRecord, BankTransactionRecord } from "@/domain/bank";

/**
 * Read-only FinTS/HBCI client for German banks (Kreissparkasse, Sparkasse,
 * Volksbank …). The credentials are stored in the local database and never reach
 * the browser. Balances and transactions are read with the PIN; a TAN is only
 * ever needed for payments, which managr does not send.
 */

export type FintsCredentials = {
  bankId: string;
  bankUrl: string;
  userId: string;
  pin: string;
  customerId: string;
  productId: string;
  productVersion: string;
  tanMethodId: number | null;
  tanMediaName: string;
  /** Serialized `BankingInformation` from a previous session, or "". */
  bankingInfo: string;
};

export type FintsTransactionResult = {
  accountExternalId: string;
  values: BankTransactionRecord;
};

export type FintsPullResult = {
  bankingInfo: string;
  tanMethodId: number | null;
  tanMediaName: string;
  accounts: BankAccountRecord[];
  transactions: FintsTransactionResult[];
};

type BankResponse = { success: boolean; requiresTan: boolean; bankAnswers?: { code: number; text: string }[] };

function parseBankingInfo(json: string): BankingInformation | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as BankingInformation;
    if (!parsed || typeof parsed.systemId !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function buildClient(credentials: FintsCredentials): FinTSClient {
  if (!credentials.productId) {
    throw new Error("A FinTS product ID is required. Register one free of charge at fints.org.");
  }
  if (!credentials.bankUrl) throw new Error("The bank's FinTS address is missing.");
  if (!credentials.bankId) throw new Error("The Bankleitzahl is missing.");
  if (!credentials.userId) throw new Error("The FinTS user ID is missing.");
  if (!credentials.pin) throw new Error("The FinTS PIN is missing.");

  const productVersion = credentials.productVersion || "1.0";
  const bankingInfo = parseBankingInfo(credentials.bankingInfo);
  const config = bankingInfo
    ? FinTSConfig.fromBankingInformation(
        credentials.productId,
        productVersion,
        bankingInfo,
        credentials.userId,
        credentials.pin,
        credentials.tanMethodId ?? undefined,
        credentials.tanMediaName || undefined,
        credentials.customerId || undefined,
      )
    : FinTSConfig.forFirstTimeUse(
        credentials.productId,
        productVersion,
        credentials.bankUrl,
        credentials.bankId,
        credentials.userId,
        credentials.pin,
        credentials.customerId || undefined,
      );
  return new FinTSClient(config);
}

function requireSuccess(response: BankResponse): void {
  if (response.requiresTan) {
    throw new Error("The bank asked for a TAN. managr reads balances and transactions with the PIN only.");
  }
  if (!response.success) {
    const detail = (response.bankAnswers ?? [])
      .map((answer) => `${answer.code} ${answer.text}`.trim())
      .filter(Boolean)
      .join(" · ");
    throw new Error(detail ? `The bank rejected the request: ${detail}` : "The bank rejected the request.");
  }
}

/** Ensures the user's accounts are loaded, running the initial synchronization on first use. */
async function ensureAccounts(client: FinTSClient): Promise<BankAccount[]> {
  const known = client.config.bankingInformation.upd?.bankAccounts ?? [];
  if (known.length === 0) {
    // The first synchronization reports only the bank's BPD, not the accounts.
    let response = await client.synchronize();
    requireSuccess(response);
    const ids = client.config.bankingInformation.bpd?.availableTanMethodIds ?? [];
    if (ids.length === 0) throw new Error("The bank reported no TAN method for read access.");
    if (!client.config.selectedTanMethod) client.selectTanMethod(ids[0]);
    response = await client.synchronize();
    requireSuccess(response);
  } else {
    // A later session re-synchronizes once to pick up new or closed accounts.
    requireSuccess(await client.synchronize());
  }
  const accounts = client.config.bankingInformation.upd?.bankAccounts ?? [];
  if (accounts.length === 0) throw new Error("The bank reported no accounts for this user.");
  return accounts;
}

async function fetchBalance(
  client: FinTSClient,
  account: BankAccount,
): Promise<{ balance?: number; availableAmount?: number; date?: Date }> {
  if (!client.canGetAccountBalance(account)) return {};
  const response = await client.getAccountBalance(account);
  requireSuccess(response);
  return {
    balance: response.balance?.balance,
    availableAmount: response.balance?.availableAmount,
    date: response.balance?.date,
  };
}

/** A bank caps one statement request; the window is pulled in 90-day chunks. */
async function fetchStatements(client: FinTSClient, account: BankAccount, from: Date, to: Date): Promise<Transaction[]> {
  if (!client.canGetAccountStatements(account)) return [];
  const rows: Transaction[] = [];
  const chunkMs = 90 * 24 * 60 * 60 * 1000;
  let cursor = new Date(from.getTime());
  const end = new Date(to.getTime());
  while (cursor.getTime() < end.getTime()) {
    const chunkEnd = new Date(Math.min(cursor.getTime() + chunkMs, end.getTime()));
    const response = await client.getAccountStatements(account, cursor, chunkEnd);
    requireSuccess(response);
    for (const statement of response.statements) rows.push(...(statement.transactions ?? []));
    cursor = chunkEnd;
  }
  return rows;
}

export async function pullFints(
  credentials: FintsCredentials,
  window: { from: Date; to: Date },
): Promise<FintsPullResult> {
  const client = buildClient(credentials);
  const rawAccounts = await ensureAccounts(client);

  const accounts: BankAccountRecord[] = [];
  const transactions: FintsTransactionResult[] = [];
  const seen = new Set<string>();
  for (const raw of rawAccounts) {
    const account = mapFintsAccount(raw, await fetchBalance(client, raw));
    if (!account) continue;
    accounts.push(account);
    for (const tx of await fetchStatements(client, raw, window.from, window.to)) {
      const values = mapFintsTransaction(tx);
      if (!values) continue;
      // Chunked statement requests can hand back the same booking twice; a stable
      // id lets us store it once.
      const key = `${account.externalId}\u0001${values.externalId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      transactions.push({ accountExternalId: account.externalId, values });
    }
  }

  return {
    bankingInfo: JSON.stringify(client.config.bankingInformation),
    tanMethodId: client.config.tanMethodId ?? null,
    tanMediaName: client.config.tanMediaName ?? "",
    accounts,
    transactions,
  };
}
