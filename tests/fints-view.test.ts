import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { bankAccounts, bankConnections, bankTransactions } from "@/db/schema";
import { connectFintsBank, syncFintsConnection } from "@/server/bank";
import { bankView } from "@/server/views";

vi.mock("lib-fints", () => {
  const accounts = [
    {
      accountNumber: "1234567890",
      iban: "DE98604500500123456789",
      bic: "SOLADES1LBG",
      currency: "EUR",
      accountType: "CheckingAccount",
      product: "Privatkonto",
      holder1: "Mara Elling",
    },
  ];
  const balance = { balance: 1234.56, availableAmount: 1000, date: new Date("2026-11-30T10:00:00.000Z") };
  const transactions = [
    {
      valueDate: new Date("2026-11-27T00:00:00.000Z"),
      entryDate: new Date("2026-11-26T00:00:00.000Z"),
      amount: -1190,
      transactionType: "008",
      customerReference: "RE-2026-0042",
      bankReference: "NONREF",
      bookingText: "SEPA-Überweisung",
      purpose: "Miete Atelier",
      remoteName: "Le Petit Bistro",
    },
  ];

  class FinTSConfig {
    bankingInformation: Record<string, unknown> = { systemId: "0", bankMessages: [] };
    tanMethodId: number | null = null;
    tanMediaName = "";

    static forFirstTimeUse() {
      return new FinTSConfig();
    }

    static fromBankingInformation(_productId: string, _productVersion: string, bankingInformation?: Record<string, unknown>, _userId?: string, _pin?: string, tanMethodId?: number, tanMediaName?: string) {
      const config = new FinTSConfig();
      config.bankingInformation = bankingInformation ?? { systemId: "0", bankMessages: [] };
      config.tanMethodId = tanMethodId ?? null;
      config.tanMediaName = tanMediaName ?? "";
      return config;
    }

    get selectedTanMethod() {
      return this.tanMethodId === null ? undefined : { id: this.tanMethodId, name: "pushTAN" };
    }

    selectTanMethod(id: number) {
      this.tanMethodId = id;
    }

    selectTanMedia(name: string) {
      this.tanMediaName = name;
    }
  }

  class FinTSClient {
    config: FinTSConfig;

    constructor(config: FinTSConfig) {
      this.config = config;
    }

    selectTanMethod(id: number) {
      return this.config.selectTanMethod(id);
    }

    async synchronize() {
      if (!this.config.bankingInformation.bpd) {
        this.config.bankingInformation.bpd = { availableTanMethodIds: [920] };
      }
      if (!this.config.bankingInformation.upd) {
        this.config.bankingInformation.upd = { bankAccounts: accounts };
      }
      return {
        success: true,
        requiresTan: false,
        bankingInformationUpdated: false,
        bankAnswers: [],
        bankingInformation: this.config.bankingInformation,
      };
    }

    canGetAccountBalance() {
      return true;
    }

    async getAccountBalance() {
      return { success: true, requiresTan: false, bankAnswers: [], balance };
    }

    canGetAccountStatements() {
      return true;
    }

    async getAccountStatements() {
      return { success: true, requiresTan: false, bankAnswers: [], statements: [{ transactions }] };
    }
  }

  return { FinTSClient, FinTSConfig };
});

const repo = process.cwd();
let dir = "";

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-fints-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(dir, "src/db/migrations"), { recursive: true });
  process.chdir(dir);
  getDb();
});

afterAll(() => {
  process.chdir(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

const input = {
  companyId: 1,
  bankId: "60450050",
  bankUrl: "https://banking-bw4.s-fints-pt-bw.de/fints30",
  userId: "1234567890",
  pin: "784512",
  customerId: "",
  productId: "TEST-PRODUCT",
  productVersion: "1.0",
  bankName: "Kreissparkasse Ludwigsburg",
};

describe("FinTS sync and view", () => {
  it("stores a connection, its accounts, and the transactions without exposing the PIN", async () => {
    const result = await connectFintsBank(input);
    expect(result).toMatchObject({ bankName: "Kreissparkasse Ludwigsburg", accounts: 1, transactions: 1, transactionError: "" });

    const db = getDb();
    const connection = db.select().from(bankConnections).get();
    expect(connection?.provider).toBe("fints");
    expect(connection?.login).toBe("1234567890");
    expect(connection?.bankId).toBe("60450050");
    expect(connection?.secretKey).toBe("784512");
    expect(connection?.status).toBe("ok");
    expect(connection?.bankingInfo).toContain("systemId");
    expect(db.select().from(bankAccounts).all()).toHaveLength(1);
    expect(db.select().from(bankTransactions).all()).toHaveLength(1);

    const view = bankView(2026, false);
    expect(view.connections).toHaveLength(1);
    expect(view.connections[0]?.provider).toBe("fints");
    expect(view.accounts).toHaveLength(1);
    expect(view.transactions).toHaveLength(1);
    expect(view.transactions[0]?.amountCents).toBe(-119_000);
    expect(view.accounts[0]?.balanceCents).toBe(123_456);
    expect(view.connections[0]?.secretHint).toBe("••••4512");
    expect(JSON.stringify(view)).not.toContain("784512");
  });

  it("synchronizes again without duplicating the stored transaction", async () => {
    const result = await syncFintsConnection(1);
    expect(result).toMatchObject({ accounts: 1, transactions: 1 });
    const db = getDb();
    expect(db.select().from(bankTransactions).all()).toHaveLength(1);
    const connection = db.select().from(bankConnections).get();
    expect(connection?.status).toBe("ok");
    expect(connection?.lastSyncedAt).toBeTruthy();
  });
});
