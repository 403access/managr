/**
 * One-time backfill for invoices that were issued before handovers existed.
 *
 * For every finalized invoice it ensures the generated PDF exists as a
 * document and is attached to a draft handover for the customer/project.
 * It is idempotent, so a second run changes nothing.
 *
 * Usage:
 *   bun run db:invoice-handovers
 *   bun run db:invoice-handovers -- --dry-run
 */
import { and, inArray, isNull } from "drizzle-orm";
import { getDb } from "../src/db/client";
import { invoices } from "../src/db/schema";
import { ensureInvoiceHandover } from "../src/server/invoice-handover";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const db = getDb();
  const rows = db
    .select({ id: invoices.id, number: invoices.number, status: invoices.status, companyId: invoices.companyId })
    .from(invoices)
    .where(and(inArray(invoices.status, ["issued", "partial", "paid"]), isNull(invoices.deletedAt)))
    .orderBy(invoices.id)
    .all();

  console.log(`${rows.length} finalized invoice(s) in the active database.`);
  let handovers = 0;
  let documents = 0;
  let unchanged = 0;
  let failed = 0;

  for (const row of rows) {
    const label = row.number ?? `#${row.id}`;
    if (dryRun) {
      console.log(`would ensure ${label} (${row.status})`);
      continue;
    }
    try {
      const result = await ensureInvoiceHandover(row.id);
      if (result.createdHandover) handovers += 1;
      if (result.createdDocument) documents += 1;
      if (!result.createdHandover && !result.createdDocument) unchanged += 1;
      console.log(`${label}: handover ${result.handoverId}, document ${result.documentId}${result.createdHandover ? ", new handover" : ""}${result.createdDocument ? ", new PDF" : ""}`);
    } catch (error) {
      failed += 1;
      console.error(`${label}: ${error instanceof Error ? error.message : "failed"}`);
    }
  }

  if (!dryRun) {
    console.log(`Done. ${handovers} new handover(s), ${documents} new invoice PDF(s), ${unchanged} unchanged, ${failed} failed.`);
  }
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
