import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { extractPdfPages, linesFromPages, parseSupplierInvoice } from "@/server/services/invoice-pdf";
import { aiReadInvoice, mergeReading } from "@/server/services/invoice-ai";
import { matchParsedInvoice } from "@/server/services/invoice-match";
import { aiConfigured } from "@/server/services/ai-client";
import mongoose from "mongoose";

export const runtime = "nodejs";

/** Reading and matching call the AI, which can take several seconds each. */
export const maxDuration = 60;

/** Time allowed for the AI in one upload; after this the built-in reader's answer is used. */
const AI_BUDGET_MS = 40_000;

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Read a supplier invoice PDF and return the parsed header + lines, matched to
 * the vendor, the catalogue and the PO, plus the PO shortage picture. The PO is
 * the order sent as `primaryOrder` when there is one, else the one the bill names.
 * Read-only: nothing is saved — the capture form confirms it first.
 */
export async function POST(req: NextRequest) {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("goods_receipt.create")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  let file: File | null = null;
  let forOrder = "";
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
    forOrder = String(form.get("primaryOrder") ?? "");
  } catch {
    return errorResponse("Upload the invoice as a PDF file", "VALIDATION_ERROR", 400);
  }
  if (!file) return errorResponse("Upload the invoice as a PDF file", "VALIDATION_ERROR", 400);
  if (file.size > MAX_BYTES) return errorResponse("That PDF is over 10 MB", "VALIDATION_ERROR", 400);

  const buffer = Buffer.from(await file.arrayBuffer());
  if (!buffer.subarray(0, 5).toString("latin1").startsWith("%PDF-"))
    return errorResponse("That file is not a PDF", "VALIDATION_ERROR", 400);

  try {
    const pages = await extractPdfPages(buffer);
    const lines = linesFromPages(pages);
    // A scanned/image-only PDF has no text layer to read — say so plainly instead of guessing.
    if (lines.join(" ").trim().length < 40)
      return errorResponse(
        "This PDF has no readable text (it looks like a scanned image) — OCR is not built in, so please capture this bill manually.",
        "UNREADABLE_PDF",
        422
      );
    const deadline = Date.now() + AI_BUDGET_MS;
    let parsed = parseSupplierInvoice(lines, pages);
    const reading = await aiReadInvoice(pages.map((p) => p.map((l) => l.text)), deadline, parsed.taxableTotal);
    if (reading) parsed = mergeReading(parsed, reading, lines);
    else if (await aiConfigured())
      parsed.warnings = [...(parsed.warnings ?? []), "The AI reader is busy, so only the basic reading was done. Check every field, or upload the bill again in a minute."];
    if (!parsed.invoiceNo && parsed.lines.length === 0)
      return errorResponse("Could not read an invoice number or any item lines from that PDF — is it a supplier TAX INVOICE?", "UNREADABLE_PDF", 422);
    const { matchWarnings, ...match } = await matchParsedInvoice(parsed, { orderId: mongoose.isValidObjectId(forOrder) ? forOrder : undefined, deadline });
    if (matchWarnings.length) parsed.warnings = [...matchWarnings, ...(parsed.warnings ?? [])];
    return successResponse({ parsed, ...match });
  } catch (err) {
    console.error("Invoice PDF upload failed:", err);
    const msg = err instanceof Error ? err.message : "";
    // A fault in the server's own PDF reader is not the user's file: say so, so it is reported rather than blamed on the PDF.
    if (/worker|cannot find module|DOMMatrix|Path2D|ImageData|canvas/i.test(msg))
      return errorResponse("The server's PDF reader could not start — this is not a problem with your file. Please tell the administrator, and capture this bill manually for now.", "PDF_READER_UNAVAILABLE", 500);
    if (/invalid|password|encrypted/i.test(msg))
      return errorResponse("That PDF could not be read (it may be scanned or password-protected) — capture it manually instead", "UNREADABLE_PDF", 422);
    return errorResponse("Could not read that PDF — capture it manually, or try again", "UNREADABLE_PDF", 422);
  }
}
