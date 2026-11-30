import "server-only";
import { and, eq, notInArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bankAccounts, bankConnections, bankTransactions } from "@/db/schema";
import {
  mapQontoAccount,
  mapQontoTransaction,
  qontoSyncWindow,
  type BankAccountRecord,
  type BankTransactionRecord,
  type QontoEnvironment,
  type QontoOrganization,
} from "@/domain/bank";
import { fintsSyncWindow } from "@/domain/fints";
import { fetchQontoOrganization, fetchQontoTransactions, type QontoCredentials } from "./qonto";
import { pullFints, type FintsCredentials } from "./fints";

type Connection = typeof bankConnections.$inferSelect;

export type BankSyncResult = {
  accounts: number;
  transactions: number;
  lastSyncedAt: string;
};

export type BankConnectResult = {
  connectionId: number;
  orgName: string;
  accounts: number;
  transactions: number;
  lastSyncedAt: string | null;
  transactionError: string;
};

export type FintsConnectResult = {
  connectionId: number;
  bankName: string;
  accounts: number;
  transactions: number;
  lastSyncedAt: string | null;
  transactionError: string;
};

function qontoCredentialsOf(connection: Connection): QontoCredentials {
  return {
    login: connection.login,
    secretKey: connection.secretKey,
    environment: connection.environment as QontoEnvironment,
    stagingToken: connection.stagingToken,
  };
}

function fintsCredentialsOf(connection: Connection): FintsCredentials {
  return {
    bankId: connection.bankId,
    bankUrl: connection.bankUrl,
    userId: connection.login,
    pin: connection.secretKey,
    customerId: connection.customerId,
    productId: connection.productId,
    productVersion: connection.productVersion,
    tanMethodId: connection.tanMethodId,
    tanMediaName: connection.tanMediaName,
    bankingInfo: connection.bankingInfo,
  };
}

function qontoMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Qonto could not be synchronized.";
}

function fintsMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The bank could not be synchronized.";
}

function markConnection(
  connectionId: number,
  values: {
    status: string;
    lastError: string;
    lastSyncedAt?: string | null;
    orgId?: string;
    orgName?: string;
    orgSlug?: string;
    bankingInfo?: string;
    tanMethodId?: number | null;
    tanMediaName?: string;
  },
) {
  getDb().update(bankConnections).set(values).where(eq(bankConnections.id, connectionId)).run();
}

function storeAccounts(connection: Connection, records: BankAccountRecord[]): Map<string, number> {
  const db = getDb();
  const ids = new Map<string, number>();
  const syncedAt = new Date().toISOString();
  for (const account of records) {
    const row = db
      .insert(bankAccounts)
      .values({ connectionId: connection.id, companyId: connection.companyId, ...account, syncedAt })
      .onConflictDoUpdate({
        target: [bankAccounts.connectionId, bankAccounts.externalId],
        set: { ...account, syncedAt },
      })
      .returning({ id: bankAccounts.id })
      .get();
    if (row) ids.set(account.externalId, row.id);
  }
  // An account that vanishes is treated as closed, so its stale balance no
  // longer counts in the total.
  const returned = [...ids.keys()];
  if (returned.length > 0) {
    db.update(bankAccounts)
      .set({ status: "closed", syncedAt })
      .where(and(eq(bankAccounts.connectionId, connection.id), notInArray(bankAccounts.externalId, returned)))
      .run();
  } else {
    db.update(bankAccounts)
      .set({ status: "closed", syncedAt })
      .where(eq(bankAccounts.connectionId, connection.id))
      .run();
  }
  return ids;
}

function storeTransactions(companyId: number, rows: { accountId: number; values: BankTransactionRecord }[]): number {
  const db = getDb();
  const syncedAt = new Date().toISOString();
  let stored = 0;
  db.transaction((tx) => {
    for (const row of rows) {
      tx.insert(bankTransactions)
        .values({ accountId: row.accountId, companyId, ...row.values, syncedAt })
        .onConflictDoUpdate({
          target: [bankTransactions.accountId, bankTransactions.externalId],
          set: { ...row.values, syncedAt },
        })
        .run();
      stored += 1;
    }
  });
  return stored;
}

async function pullQonto(connection: Connection, organization: QontoOrganization): Promise<BankSyncResult> {
  const startedAt = new Date().toISOString();
  const window = qontoSyncWindow(connection.lastSyncedAt, new Date(startedAt));

  const records = organization.bankAccounts.map(mapQontoAccount).filter((row): row is BankAccountRecord => Boolean(row));
  const accountIds = storeAccounts(connection, records);

  let rows: { accountId: number; values: BankTransactionRecord }[] = [];
  try {
    for (const [externalId, accountId] of accountIds) {
      const transactions = await fetchQontoTransactions(qontoCredentialsOf(connection), externalId, window.from, window.to);
      for (const raw of transactions) {
        if (raw.bank_account_id && raw.bank_account_id !== externalId) continue;
        const values = mapQontoTransaction(raw);
        if (values) rows.push({ accountId, values });
      }
    }
  } catch (error) {
    markConnection(connection.id, { status: "error", lastError: qontoMessageOf(error) });
    throw error;
  }

  const transactions = storeTransactions(connection.companyId, rows);
  markConnection(connection.id, {
    status: "ok",
    lastError: "",
    lastSyncedAt: startedAt,
    orgId: organization.id,
    orgName: organization.name,
    orgSlug: organization.slug,
  });
  return { accounts: accountIds.size, transactions, lastSyncedAt: startedAt };
}

async function pullFintsConnection(connection: Connection): Promise<BankSyncResult> {
  const startedAt = new Date().toISOString();
  const window = fintsSyncWindow(connection.lastSyncedAt, new Date(startedAt));

  let result;
  try {
    result = await pullFints(fintsCredentialsOf(connection), window);
  } catch (error) {
    markConnection(connection.id, { status: "error", lastError: fintsMessageOf(error) });
    throw error;
  }

  const accountIds = storeAccounts(connection, result.accounts);
  const rows = result.transactions
    .map((row) => {
      const accountId = accountIds.get(row.accountExternalId);
      return accountId === undefined ? null : { accountId, values: row.values };
    })
    .filter((row): row is { accountId: number; values: BankTransactionRecord } => Boolean(row));
  const transactions = storeTransactions(connection.companyId, rows);

  markConnection(connection.id, {
    status: "ok",
    lastError: "",
    lastSyncedAt: startedAt,
    bankingInfo: result.bankingInfo,
    tanMethodId: result.tanMethodId,
    tanMediaName: result.tanMediaName,
  });
  return { accounts: accountIds.size, transactions, lastSyncedAt: startedAt };
}

export async function connectBank(input: {
  companyId: number;
  login: string;
  secretKey: string;
  environment: QontoEnvironment;
  stagingToken: string;
}): Promise<BankConnectResult> {
  const credentials: QontoCredentials = {
    login: input.login,
    secretKey: input.secretKey,
    environment: input.environment,
    stagingToken: input.stagingToken,
  };
  const organization = await fetchQontoOrganization(credentials);
  const db = getDb();
  const existing = db
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, input.companyId), eq(bankConnections.provider, "qonto")))
    .get();

  const values = {
    companyId: input.companyId,
    provider: "qonto",
    label: "Qonto",
    login: input.login,
    secretKey: input.secretKey,
    environment: input.environment,
    stagingToken: input.stagingToken,
    orgId: organization.id,
    orgName: organization.name,
    orgSlug: organization.slug,
    status: "ok",
    lastError: "",
    lastSyncedAt: null,
  };

  let connectionId: number;
  if (existing) {
    db.update(bankConnections).set(values).where(eq(bankConnections.id, existing.id)).run();
    connectionId = existing.id;
    // New credentials can point at another organization or environment. Drop the old cache.
    db.delete(bankAccounts).where(eq(bankAccounts.connectionId, connectionId)).run();
  } else {
    connectionId = Number(
      db
        .insert(bankConnections)
        .values({ ...values, createdAt: new Date().toISOString() })
        .run().lastInsertRowid,
    );
  }

  const connection = db.select().from(bankConnections).where(eq(bankConnections.id, connectionId)).get();
  if (!connection) throw new Error("The Qonto connection was not found.");
  try {
    const result = await pullQonto(connection, organization);
    return {
      connectionId,
      orgName: organization.name,
      accounts: result.accounts,
      transactions: result.transactions,
      lastSyncedAt: result.lastSyncedAt,
      transactionError: "",
    };
  } catch (error) {
    markConnection(connectionId, { status: "error", lastError: qontoMessageOf(error) });
    return {
      connectionId,
      orgName: organization.name,
      accounts: organization.bankAccounts.filter((account) => Boolean(account.id)).length,
      transactions: 0,
      lastSyncedAt: null,
      transactionError: qontoMessageOf(error),
    };
  }
}

export async function syncBankConnection(companyId: number): Promise<BankSyncResult> {
  const connection = getDb()
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, companyId), eq(bankConnections.provider, "qonto")))
    .get();
  if (!connection) throw new Error("The Qonto connection was not found.");
  try {
    const organization = await fetchQontoOrganization(qontoCredentialsOf(connection));
    return await pullQonto(connection, organization);
  } catch (error) {
    markConnection(connection.id, { status: "error", lastError: qontoMessageOf(error) });
    throw error;
  }
}

export async function connectFintsBank(input: {
  companyId: number;
  bankId: string;
  bankUrl: string;
  userId: string;
  pin: string;
  customerId: string;
  productId: string;
  productVersion: string;
  bankName: string;
}): Promise<FintsConnectResult> {
  const db = getDb();
  const existing = db
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, input.companyId), eq(bankConnections.provider, "fints")))
    .get();

  const values = {
    companyId: input.companyId,
    provider: "fints",
    label: input.bankName || "FinTS",
    login: input.userId,
    secretKey: input.pin,
    bankId: input.bankId,
    bankUrl: input.bankUrl,
    customerId: input.customerId,
    productId: input.productId,
    productVersion: input.productVersion,
    orgName: input.bankName || "FinTS",
    status: "ok",
    lastError: "",
    lastSyncedAt: null,
  };

  let connectionId: number;
  if (existing) {
    db.update(bankConnections).set(values).where(eq(bankConnections.id, existing.id)).run();
    connectionId = existing.id;
    // New credentials can point at another bank or user. Drop the old cache.
    db.delete(bankAccounts).where(eq(bankAccounts.connectionId, connectionId)).run();
  } else {
    connectionId = Number(
      db
        .insert(bankConnections)
        .values({ ...values, createdAt: new Date().toISOString() })
        .run().lastInsertRowid,
    );
  }

  const connection = db.select().from(bankConnections).where(eq(bankConnections.id, connectionId)).get();
  if (!connection) throw new Error("The FinTS connection was not found.");
  try {
    const result = await pullFintsConnection(connection);
    return {
      connectionId,
      bankName: input.bankName || "FinTS",
      accounts: result.accounts,
      transactions: result.transactions,
      lastSyncedAt: result.lastSyncedAt,
      transactionError: "",
    };
  } catch (error) {
    markConnection(connectionId, { status: "error", lastError: fintsMessageOf(error) });
    return {
      connectionId,
      bankName: input.bankName || "FinTS",
      accounts: 0,
      transactions: 0,
      lastSyncedAt: null,
      transactionError: fintsMessageOf(error),
    };
  }
}

export async function syncFintsConnection(companyId: number): Promise<BankSyncResult> {
  const connection = getDb()
    .select()
    .from(bankConnections)
    .where(and(eq(bankConnections.companyId, companyId), eq(bankConnections.provider, "fints")))
    .get();
  if (!connection) throw new Error("The FinTS connection was not found.");
  return pullFintsConnection(connection);
}
