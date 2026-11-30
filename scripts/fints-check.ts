/**
 * Verifies FinTS/HBCI credentials against the bank before they are stored in the app.
 *
 *   FINTS_BLZ=60450050 FINTS_URL=https://banking-bw4.s-fints-pt-bw.de/fints30 \
 *   FINTS_USER_ID=... FINTS_PIN=... FINTS_PRODUCT_ID=... bun run fints:check
 *
 * Optional: FINTS_PRODUCT_VERSION (defaults to 1.0) and FINTS_CUSTOMER_ID.
 *
 * The script prints the accounts, their balances, and the latest transactions. It
 * never prints the PIN and writes nothing to the database. Connect the company at
 * /bank afterwards.
 */
import { existsSync } from "node:fs";
import { FinTSClient, FinTSConfig } from "lib-fints";

// `bun run` starts the script through tsx, which does not read Next's env files.
for (const file of [".env.local", ".env"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

const bankId = process.env.FINTS_BLZ?.trim() ?? "";
const url = process.env.FINTS_URL?.trim() ?? "";
const userId = process.env.FINTS_USER_ID?.trim() ?? "";
const pin = process.env.FINTS_PIN?.trim() ?? "";
const productId = process.env.FINTS_PRODUCT_ID?.trim() ?? "";
const productVersion = process.env.FINTS_PRODUCT_VERSION?.trim() || "1.0";
const customerId = process.env.FINTS_CUSTOMER_ID?.trim() ?? "";

function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

if (!/^\d{8}$/.test(bankId)) fail("FINTS_BLZ must be an eight-digit Bankleitzahl.");
if (!/^https:\/\//i.test(url)) fail("FINTS_URL must be an https:// URL.");
if (!userId) fail("FINTS_USER_ID is missing.");
if (!pin) fail("FINTS_PIN is missing.");
if (!productId) fail("FINTS_PRODUCT_ID is missing. Register one free of charge at fints.org.");

function maskIban(iban: string): string {
  return iban.length <= 8 ? iban : `${iban.slice(0, 4)}…${iban.slice(-4)}`;
}

function euro(cents: number): string {
  return new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(cents / 100);
}

type Response = { success: boolean; requiresTan: boolean; bankAnswers?: { code: number; text: string }[] };

function requireSuccess(response: Response): void {
  if (response.requiresTan) fail("The bank asked for a TAN. managr reads with the PIN only.");
  if (!response.success) {
    const detail = (response.bankAnswers ?? []).map((answer) => `${answer.code} ${answer.text}`.trim()).filter(Boolean).join(" · ");
    fail(detail ? `The bank rejected the request: ${detail}` : "The bank rejected the request.");
  }
}

async function main(): Promise<void> {
  const config = FinTSConfig.forFirstTimeUse(productId, productVersion, url, bankId, userId, pin, customerId || undefined);
  const client = new FinTSClient(config);

  let response = await client.synchronize();
  requireSuccess(response);
  const ids = client.config.bankingInformation.bpd?.availableTanMethodIds ?? [];
  if (ids.length === 0) fail("The bank reported no TAN method for read access.");
  client.selectTanMethod(ids[0]);
  response = await client.synchronize();
  requireSuccess(response);

  const accounts = client.config.bankingInformation.upd?.bankAccounts ?? [];
  if (accounts.length === 0) fail("The bank reported no accounts for this user.");
  console.log(`✓ ${accounts.length} accounts for user ${userId}\n`);

  for (const account of accounts) {
    const name = account.product || account.accountType || account.accountNumber;
    console.log(`  · ${name} (${account.accountNumber})`);
    if (account.iban) console.log(`    ${maskIban(account.iban)} ${account.currency ?? "EUR"}`);

    if (client.canGetAccountBalance(account)) {
      const balanceResponse = await client.getAccountBalance(account);
      requireSuccess(balanceResponse);
      const balance = balanceResponse.balance;
      if (balance) {
        console.log(`    Saldo ${euro(Math.round(balance.balance * 100))}${balance.availableAmount !== undefined ? ` · verfügbar ${euro(Math.round(balance.availableAmount * 100))}` : ""}`);
      }
    }
  }

  const first = accounts[0];
  if (first && client.canGetAccountStatements(first)) {
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    const statementResponse = await client.getAccountStatements(first, from, to);
    requireSuccess(statementResponse);
    const rows = statementResponse.statements.flatMap((statement) => statement.transactions ?? []);
    console.log(`\n✓ Transactions readable (last 30 days, newest first)`);
    for (const row of rows) {
      const sign = row.amount >= 0 ? "+" : "−";
      const counterparty = row.remoteName || row.bookingText || "—";
      const date = row.entryDate?.toISOString().slice(0, 10) ?? "";
      console.log(`  · ${date}  ${sign}${euro(Math.round(Math.abs(row.amount) * 100))}  ${counterparty}`);
    }
    if (rows.length === 0) console.log("  (no transactions in the window; the account is still readable)");
  }

  console.log("\n✓ The credentials work for accounts and transactions.");
  console.log("  Save them in the app at /bank — bank code, FinTS address, user ID, PIN, and product ID.\n");
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
