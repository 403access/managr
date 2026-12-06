import "server-only";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument } from "pdf-lib";
import { totalsCalculator } from "factur-x-kit";
import { formatDate } from "@/domain/calendar";
import { hasInvoiceLetter, invoiceLetterFromInvoice, invoicePaymentDays } from "@/domain/invoice-letter";
import { formatEuro } from "@/domain/money";
import { toXRechnungInput } from "./xrechnung";
import { toZugferdInput } from "./zugferd";
import { createZugferdPdfTemplate, type ZugferdLetter } from "./zugferd-pdf";
import type { loadInvoice } from "./queries";

type Loaded = NonNullable<ReturnType<typeof loadInvoice>>;

/** A generated invoice is a document in its own right, so a handover carries the PDF. */
export function invoicePdfFilename(number: string | null, id: number): string {
  const safe = (number ?? `rechnung-${id}`)
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${safe || `rechnung-${id}`}.pdf`;
}

export function invoicePdfTitle(number: string | null, id: number): string {
  return `Rechnung ${number ?? `#${id}`}`;
}

/**
 * Renders the same printable invoice the ZUGFeRD download uses, without
 * requiring the invoice to pass the e-invoice checks. A draft or a plain
 * invoice still belongs in a handover.
 */
export async function invoicePdf(loaded: Loaded): Promise<Uint8Array> {
  const input = toXRechnungInput(loaded.company, loaded);
  const profile = totalsCalculator(toZugferdInput(input));
  const letter = invoiceLetterFromInvoice(loaded.invoice);
  const letterData: ZugferdLetter | null =
    letter && hasInvoiceLetter(letter)
      ? {
          letter,
          variables: {
            subject: letter.subject,
            amount: formatEuro(input.grossCents),
            days: invoicePaymentDays(input.issueDate, input.dueDate),
            dueDate: formatDate(input.dueDate),
          },
        }
      : null;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  await createZugferdPdfTemplate(letterData)(profile, pdf, "de-DE");
  return pdf.save();
}
