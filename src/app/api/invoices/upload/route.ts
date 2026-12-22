import { NextRequest } from "next/server";
import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse, successResponse } from "@/lib/api-utils";
import { extractPdfPages, linesFromPages, parseSupplierInvoice, matchParsedInvoice, samePoRef } from "@/server/services/invoice-pdf";
import { PrimaryOrder } from "@/server/models/primary-order";
import mongoose from "mongoose";

export const runtime = "nodejs";

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Read a supplier invoice PDF (Cavitak TAX INVOICE format) and return the
 * parsed header + lines, matched to the vendor, the PO named in
 * "Customer Ref No" and the catalogue, plus the PO shortage picture.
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
    const parsed = parseSupplierInvoice(lines, pages);
    if (!parsed.invoiceNo && parsed.lines.length === 0)
      return errorResponse("Could not read an invoice number or any item lines from that PDF — is it a supplier TAX INVOICE?", "UNREADABLE_PDF", 422);
    // Receiving a specific order: that order is the PO, even if the bill does not print its number.
    // If the bill names a different PO, say so rather than quietly matching the wrong one.
    if (forOrder && mongoose.isValidObjectId(forOrder)) {
      const order = await PrimaryOrder.findOne({ _id: forOrder, isDeleted: { $ne: true } }).select("orderNo").lean<{ orderNo: string }>();
      if (order) {
        if (!parsed.customerRefNo) parsed.customerRefNo = order.orderNo;
        else if (!samePoRef(parsed.customerRefNo, order.orderNo))
          parsed.warnings = [...(parsed.warnings ?? []), `This bill refers to PO ${parsed.customerRefNo}, but you are receiving ${order.orderNo}. Check it is the right bill.`];
      }
    }
    const match = await matchParsedInvoice(parsed);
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
