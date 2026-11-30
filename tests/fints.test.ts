import { describe, expect, it } from "vitest";
import {
  KREISSPARKASSE_LUDWIGSBURG,
  fintsAccountTypeName,
  fintsDate,
  fintsEuroToCents,
  fintsSyncWindow,
  fintsTransactionId,
  mapFintsAccount,
  mapFintsTransaction,
} from "@/domain/fints";

describe("FinTS euro conversion", () => {
  it("rounds decimal euro to cents and tolerates missing values", () => {
    expect(fintsEuroToCents(12.34)).toBe(1_234);
    expect(fintsEuroToCents(-1190.5)).toBe(-119_050);
    expect(fintsEuroToCents(0)).toBe(0);
    expect(fintsEuroToCents(null)).toBe(0);
    expect(fintsEuroToCents(undefined)).toBe(0);
    expect(fintsEuroToCents(Number.NaN)).toBe(0);
  });
});

describe("FinTS account mapping", () => {
  it("maps a checking account with balance and available amount", () => {
    const account = mapFintsAccount(
      {
        accountNumber: "1234567890",
        iban: "DE98604500500123456789",
        bic: "SOLADES1LBG",
        currency: "EUR",
        accountType: "CheckingAccount",
        product: "Privatkonto",
      },
      { balance: 1_234.56, availableAmount: 1_000, date: new Date("2026-11-30T10:00:00.000Z") },
    );
    expect(account).toMatchObject({
      externalId: "1234567890",
      name: "Privatkonto",
      iban: "DE98604500500123456789",
      bic: "SOLADES1LBG",
      currency: "EUR",
      balanceCents: 123_456,
      authorizedBalanceCents: 100_000,
      status: "active",
      main: false,
      external: false,
    });
    expect(account?.updatedAt).toBe("2026-11-30T10:00:00.000Z");
  });

  it("falls back to the account type and includes the sub-account id", () => {
    const account = mapFintsAccount({ accountNumber: "987654321", subAccountId: "001", accountType: "SavingsAccount" });
    expect(account?.externalId).toBe("987654321-001");
    expect(account?.name).toBe("Sparkonto");
    expect(account?.balanceCents).toBe(0);
  });

  it("drops an account without an account number", () => {
    expect(mapFintsAccount({ accountNumber: "" })).toBeNull();
  });

  it("names the German account types", () => {
    expect(fintsAccountTypeName("CheckingAccount")).toBe("Girokonto");
    expect(fintsAccountTypeName("CreditCardAccount")).toBe("Kreditkarte");
    expect(fintsAccountTypeName("")).toBe("");
    expect(fintsAccountTypeName(null)).toBe("");
  });
});

describe("FinTS transaction mapping", () => {
  const debit = {
    valueDate: new Date("2026-11-27T00:00:00.000Z"),
    entryDate: new Date("2026-11-26T00:00:00.000Z"),
    amount: -1_190.0,
    transactionType: "008",
    customerReference: "RE-2026-0042",
    bankReference: "NONREF",
    bookingText: "SEPA-Überweisung",
    purpose: "RE-2026-0042 Leuchtkasten",
    remoteName: "Le Petit Bistro",
  };

  it("maps a debit with the Berlin booking date and counterparty", () => {
    const tx = mapFintsTransaction(debit);
    expect(tx).toMatchObject({
      status: "completed",
      side: "debit",
      amountCents: -119_000,
      currency: "EUR",
      label: "SEPA-Überweisung",
      counterpartyName: "Le Petit Bistro",
      reference: "RE-2026-0042",
      note: "RE-2026-0042 Leuchtkasten",
      operationType: "008",
    });
    expect(tx?.bookedOn).toBe("2026-11-26");
    expect(tx?.settledAt).toBe("2026-11-27");
  });

  it("treats a positive amount as a credit and drops a row without a date", () => {
    const credit = mapFintsTransaction({ entryDate: new Date("2026-11-26T00:00:00.000Z"), amount: 500 });
    expect(credit?.side).toBe("credit");
    expect(credit?.amountCents).toBe(50_000);
    expect(mapFintsTransaction({ amount: 100 })).toBeNull();
  });

  it("hashes a stable id from the booking fields", () => {
    const id = fintsTransactionId(debit);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(fintsTransactionId(debit)).toBe(id);
    expect(fintsTransactionId({ ...debit, amount: -1_190.01 })).not.toBe(id);
  });
});

describe("FinTS sync window", () => {
  it("reads one year on first sync and one day of overlap afterwards", () => {
    const now = new Date("2026-11-30T12:00:00.000Z");
    const first = fintsSyncWindow(null, now);
    expect(first.from.getTime()).toBe(new Date("2025-11-30T12:00:00.000Z").getTime());
    expect(first.to.getTime()).toBe(now.getTime());

    const next = fintsSyncWindow("2026-11-29T12:00:00.000Z", now);
    expect(next.from.getTime()).toBe(new Date("2026-11-28T12:00:00.000Z").getTime());
    expect(fintsSyncWindow("not-a-date", now).from.getTime()).toBe(first.from.getTime());
  });
});

describe("Kreissparkasse Ludwigsburg", () => {
  it("ships the Bankleitzahl, BIC, and FinTS endpoint", () => {
    expect(KREISSPARKASSE_LUDWIGSBURG.bankCode).toBe("60450050");
    expect(KREISSPARKASSE_LUDWIGSBURG.bic).toBe("SOLADES1LBG");
    expect(KREISSPARKASSE_LUDWIGSBURG.fintsUrl).toMatch(/^https:\/\//);
  });
});

describe("fintsDate", () => {
  it("formats a date-only string and rejects invalid dates", () => {
    expect(fintsDate(new Date("2026-01-02T23:30:00.000Z"))).toBe("2026-01-03");
    expect(fintsDate(null)).toBe("");
    expect(fintsDate(undefined)).toBe("");
  });
});
