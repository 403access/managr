/**
 * Verifies a Qonto API key against the live API before it is stored in the app.
 *
 *   QONTO_LOGIN=... QONTO_SECRET_KEY=... bun run qonto:check
 *
 * Optional: QONTO_ENVIRONMENT=sandbox and QONTO_STAGING_TOKEN=...
 *
 * The script prints the organization, its bank accounts, and the latest
 * transactions of the main account. It never prints the secret key and writes
 * nothing to the database. Connect the company at /bank afterwards.
 */
import { existsSync } from "node:fs";
import {
  mapQontoAccount,
  mapQontoTransaction,
  qontoAuthorization,
  qontoBaseUrl,
  qontoErrorMessage,
  type QontoBankAccount,
  type QontoEnvironment,
  type QontoTransaction,
} from "../src/domain/bank";

// `bun run` starts the script through tsx, which does not read Next's env files.
// Real environment variables still win over the file.
for (const file of [".env.local", ".env"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

type OrganizationResponse = {
  organization?: {
    id?: string;
    name?: string;
    slug?: string;
    legal_name?: string | null;
    bank_accounts?: QontoBankAccount[] | null;
  } | null;
};

type TransactionsResponse = {
  transactions?: QontoTransaction[] | null;
  meta?: { next_page?: number | null; total_count?: number | null } | null;
};

const environment = (process.env.QONTO_ENVIRONMENT?.trim() || "production") as QontoEnvironment;
const login = process.env.QONTO_LOGIN?.trim() ?? "";
const secretKey = process.env.QONTO_SECRET_KEY?.trim() ?? "";
const stagingToken = process.env.QONTO_STAGING_TOKEN?.trim() ?? "";

function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

if (environment !== "production" && environment !== "sandbox") {
  fail(`QONTO_ENVIRONMENT must be "production" or "sandbox", got "${environment}".`);
}
if (!login) fail("QONTO_LOGIN is missing. It is the sign-in shown next to the Qonto API key.");
if (!secretKey) fail("QONTO_SECRET_KEY is missing.");
if (environment === "sandbox" && !stagingToken) fail("QONTO_STAGING_TOKEN is required for the sandbox.");

function maskSecret(value: string): string {
  return value.length <= 4 ? "••••" : `••••${value.slice(-4)}`;
}

function maskIban(iban: string): string {
  return iban.length <= 8 ? iban : `${iban.slice(0, 4)}…${iban.slice(-4)}`;
}

function euro(cents: number): string {
  return new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(cents / 100);
}

async function request<T>(path: string, params?: URLSearchParams): Promise<T> {
  const url = new URL(`${qontoBaseUrl(environment)}${path}`);
  if (params) url.search = params.toString();
  const headers: Record<string, string> = {
    Authorization: qontoAuthorization(login, secretKey),
    Accept: "application/json",
  };
  if (environment === "sandbox") headers["X-Qonto-Staging-Token"] = stagingToken;

  let response: Response;
  try {
    response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") fail("Qonto did not answer in time.");
    fail("Qonto could not be reached.");
  }

  if (!response.ok) {
    let detail = "";
    try {
      const body = (await response.json()) as { errors?: { detail?: string }[] };
      detail = body.errors?.[0]?.detail ?? "";
    } catch {
      // An error without a JSON body still carries the status code.
    }
    fail(qontoErrorMessage(response.status, detail));
  }
  return (await response.json()) as T;
}

async function main(): Promise<void> {
  console.log(`Qonto ${environment} · ${login}:${maskSecret(secretKey)}\n`);

  const organizationBody = await request<OrganizationResponse>("/organization");
  const organization = organizationBody.organization;
  if (!organization?.id) fail("Qonto did not return an organization.");

  const name = (organization.name ?? "").trim() || (organization.legal_name ?? "").trim() || organization.slug || "Qonto";
  console.log(`✓ Organization: ${name}`);
  console.log(`  id:   ${organization.id}`);
  console.log(`  slug: ${organization.slug ?? ""}`);
  if (organization.legal_name) console.log(`  legal name: ${organization.legal_name}`);

  const accounts = (Array.isArray(organization.bank_accounts) ? organization.bank_accounts : [])
    .map(mapQontoAccount)
    .filter((account): account is NonNullable<ReturnType<typeof mapQontoAccount>> => Boolean(account));

  if (accounts.length === 0) fail("The organization has no bank accounts visible to this API key.");

  const active = accounts.filter((account) => account.status !== "closed");
  const total = active.reduce((sum, account) => sum + account.balanceCents, 0);
  console.log(`\n✓ ${accounts.length} bank accounts (${active.length} active, ${euro(total)} total)`);
  for (const account of accounts) {
    const marks = [account.main ? "main" : "", account.status, account.external ? "external" : ""].filter(Boolean).join(", ");
    console.log(`  · ${account.name} (${marks}) ${euro(account.balanceCents)}`);
    if (account.iban) console.log(`    ${maskIban(account.iban)} ${account.currency}`);
  }

  const main = active.find((account) => account.main) ?? active[0];
  if (!main) fail("No active bank account to read transactions from.");

  const to = new Date();
  const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  const params = new URLSearchParams({
    bank_account_id: main.externalId,
    updated_at_from: from.toISOString(),
    updated_at_to: to.toISOString(),
    per_page: "5",
    page: "1",
  });
  for (const status of ["completed", "pending", "declined", "reversed"]) params.append("status[]", status);

  const transactionsBody = await request<TransactionsResponse>("/transactions", params);
  const raw = Array.isArray(transactionsBody.transactions) ? transactionsBody.transactions : [];
  const rows = raw.map(mapQontoTransaction).filter((row): row is NonNullable<ReturnType<typeof mapQontoTransaction>> => Boolean(row));

  console.log(`\n✓ Transactions readable from "${main.name}" (last 30 days, newest first)`);
  console.log(`  Qonto counts ${transactionsBody.meta?.total_count ?? rows.length} in this window; showing ${rows.length}.`);
  for (const row of rows) {
    const sign = row.amountCents >= 0 ? "+" : "−";
    const counterparty = row.counterpartyName || row.label || "—";
    console.log(`  · ${row.bookedOn}  ${sign}${euro(Math.abs(row.amountCents))}  ${row.status}  ${counterparty}`);
  }
  if (rows.length === 0) console.log("  (no transactions in the window; the account is still readable)");

  console.log("\n✓ The key works for organization and transaction reads.");
  console.log("  Save it in the app at /bank — environment, sign-in, and secret key.\n");
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
