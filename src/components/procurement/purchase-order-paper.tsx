import type { ReactNode } from "react";
import { PO_LETTERHEAD } from "@/config/brand";
import { qtyDual, r2 } from "@/lib/format";
import { rupeesInWords } from "@/lib/number-words";

export interface PurchaseOrderLine {
  lineId?: string;
  material: string;
  productId: string;
  name: string;
  make?: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: number;
  /** How much has already arrived across all receipts. */
  receivedQty?: number;
  rate: number;
  amount: number;
  /** Billable to the customer, or DIPL's own cost. */
  billingType?: "billable" | "non-billable";
  /** Free-text note typed against this line — e.g. "25 MTR X 22 ROLL" — printed under the item description. */
  remark?: string;
}

export interface PurchaseOrder {
  _id: string;
  orderNo: string;
  createdAt: string;
  orderDate?: string;
  expectedDate: string;
  destination: "inventory" | "project";
  contactPerson?: string;
  contactNumber?: string;
  status: string;
  lines: PurchaseOrderLine[];
  freight?: number;
  gstPercent?: number;
  paymentTerms?: string;
  notes?: string;
  vendor?: {
    vendorName: string;
    contactPerson?: string;
    phone?: string;
    email?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    gst?: string;
    paymentTerms?: string;
  };
  project?: { _id: string; projectId: string; name: string; location?: string } | null;
  site?: {
    name?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    contactPerson?: string;
    contactNumber?: string;
  } | null;
  createdBy?: { name: string } | null;
}

export const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const paperDate = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, ".");

const cell = "border border-black px-2 py-1";

function PaperRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex">
      <div className="w-[140px] shrink-0 text-left font-bold pr-2">{label} :</div>
      <div className="flex-1 text-left">{children}</div>
    </div>
  );
}

export function purchaseOrderTotals(o: PurchaseOrder) {
  // Every component rounded to 2dp so the printed figures add up exactly.
  const subtotal = r2(o.lines.reduce((s, l) => s + l.amount, 0));
  const freight = r2(o.freight ?? 0);
  const taxable = r2(subtotal + freight);
  const gstPercent = o.gstPercent ?? 18;
  const half = r2((taxable * gstPercent) / 200);
  const grand = r2(taxable + half * 2);
  return { subtotal, freight, taxable, gstPercent, half, grand };
}

/** The print-only CSS: hides everything on the page except #po-paper when printing. */
export function PurchaseOrderPrintStyle() {
  return (
    <style>{`
      @media print {
        @page { size: A4; margin: 10mm; }
        body * { visibility: hidden !important; }
        #po-paper, #po-paper * { visibility: visible !important; }
        #po-paper { position: absolute; left: 0; top: 0; width: 100%; }
      }
    `}</style>
  );
}

/**
 * "Download" saves the paper version as a PDF through the browser's print dialog; the file
 * name follows the page title. Matches how the client names these themselves, e.g.
 * "PO 258 Ajmera Investment Co. , Evana Heights, Parel East. Dt. 12-12-2026".
 */
export function downloadPurchaseOrderPdf(o: PurchaseOrder) {
  const previous = document.title;
  const serial = o.orderNo.match(/\d+/)?.[0] ?? o.orderNo;
  const toInventory = o.destination !== "project";
  const siteName = toInventory ? "Inventory / Warehouse" : (o.site?.name ?? o.project?.name ?? "");
  const location = toInventory ? "" : (o.site?.city ?? o.project?.location ?? "");
  const date = new Date(o.orderDate ?? o.createdAt)
    .toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" })
    .replace(/\//g, "-");

  let title = `PO ${serial}`;
  if (o.vendor?.vendorName) title += ` ${o.vendor.vendorName}`;
  if (siteName) title += ` , ${siteName}`;
  if (location) title += `, ${location}`;
  title += `. Dt. ${date}`;

  document.title = title;
  const restore = () => {
    document.title = previous;
    window.removeEventListener("afterprint", restore);
  };
  window.addEventListener("afterprint", restore);
  window.print();
}

/** The actual paper layout — identical whether reached from the PO detail page or the preview dialog. */
export function PurchaseOrderPaper({ order: o }: { order: PurchaseOrder }) {
  const { subtotal, freight, taxable, gstPercent, half, grand } = purchaseOrderTotals(o);
  const rows = Math.max(8, o.lines.length);
  const vendorAddress = o.vendor ? [o.vendor.address, o.vendor.city, o.vendor.state, o.vendor.pincode].filter(Boolean).join(", ") : "";
  const toInventory = o.destination !== "project";
  const siteAddress = toInventory
    ? PO_LETTERHEAD.address
    : [o.site?.address, o.site?.city, o.site?.state, o.site?.pincode].filter(Boolean).join(", ") || o.project?.location || "";
  const paymentTerms = o.paymentTerms || o.vendor?.paymentTerms || "";

  return (
    <div id="po-paper" className="hidden print:block mx-auto w-full max-w-[900px] bg-white text-black border-2 border-black text-[12px] leading-snug">
      <div className="relative border-b border-black text-center px-3 py-2 min-h-[110px]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={PO_LETTERHEAD.logo} alt="DIPL" className="absolute right-3 top-1 h-[104px] w-auto" />
        <div className="text-[20px] font-bold tracking-wide">{PO_LETTERHEAD.name}</div>
        <div className="text-[11px] font-semibold px-28">{PO_LETTERHEAD.address}</div>
        <div className="text-[14px] font-bold">
          Mobile No. {PO_LETTERHEAD.mobile} &nbsp; {PO_LETTERHEAD.email}
        </div>
        <div className="text-[12px] text-blue-700 underline">GSTN {PO_LETTERHEAD.gstn}</div>
      </div>

      <div className="grid grid-cols-[1fr_auto] border-b border-black">
        <div className="text-center font-bold py-1 border-r border-black self-end">PURCHASE ORDER</div>
        <div className="font-bold">
          <div className="px-2 py-0.5 border-b border-black">P.O.No.{o.orderNo}</div>
          <div className="px-2 py-0.5">P.O. Date:-{paperDate(o.orderDate ?? o.createdAt)}</div>
        </div>
      </div>

      <div className="text-center text-[10px] py-0.5 border-b border-black">
        Please Prepare Challan /Bill in the Name of: <b className="text-[12px]">{PO_LETTERHEAD.billTo}</b>
      </div>

      <div className="grid grid-cols-2 border-b border-black">
        <div className="border-r border-black py-1.5 space-y-1.5">
          <PaperRow label="Suppliers Name"><b>{o.vendor?.vendorName?.toUpperCase()}</b></PaperRow>
          <PaperRow label="Suppliers Address"><b>{vendorAddress || "—"}</b></PaperRow>
          <PaperRow label="Contact Person"><b>{o.vendor?.contactPerson}</b></PaperRow>
          <PaperRow label="Tel"><b>{o.vendor?.phone}</b></PaperRow>
          <PaperRow label="GSTN"><b>{o.vendor?.gst}</b></PaperRow>
        </div>
        <div className="py-1.5 space-y-1.5">
          <PaperRow label="Site Name">
            <b>{toInventory ? "Inventory / Warehouse" : (o.site?.name ?? o.project?.name)?.toUpperCase()}</b>
          </PaperRow>
          <PaperRow label="Site Address">{siteAddress || "—"}</PaperRow>
          <PaperRow label="Contact Person">{o.contactPerson || (toInventory ? "" : o.site?.contactPerson)}</PaperRow>
          <PaperRow label="Mobile">{o.contactNumber || (toInventory ? "" : o.site?.contactNumber)}</PaperRow>
        </div>
      </div>

      <table className="w-full border-collapse">
        <thead>
          <tr className="font-bold text-[13px]">
            <th className={`${cell} w-12`}>Sr.No</th>
            <th className={cell}>Item Description</th>
            <th className={`${cell} w-20`}>Size</th>
            <th className={`${cell} w-14`}>Unit</th>
            <th className={`${cell} w-24`}>Quantity</th>
            <th className={`${cell} w-24`}>Unit Rate</th>
            <th className={`${cell} w-32`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, i) => {
            const l = o.lines[i];
            return (
              <tr key={i} className="h-8 align-top">
                <td className={`${cell} text-center`}>{l ? i + 1 : ""}</td>
                <td className={cell}>
                  {l && (
                    <>
                      <div className="text-center">{`${l.name}${l.make ? ` / ${l.make}` : ""}`}</div>
                      {l.remark && <div className="text-left italic pl-4">{l.remark}</div>}
                    </>
                  )}
                </td>
                <td className={`${cell} text-center`}>{l?.size}</td>
                <td className={`${cell} text-center`}>{l?.unit}</td>
                <td className={`${cell} text-center`}>{l ? qtyDual(l.quantity, l.unit, l.name, l.countedUnit, l.countedUnitSize) : ""}</td>
                <td className={`${cell} text-center`}>{l ? money(l.rate) : ""}</td>
                <td className={`${cell} text-right`}>{l ? money(l.amount) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <table className="w-full border-collapse font-bold">
        <tbody>
          {(
            [
              ["SUBTOTAL", subtotal],
              ["Freight", freight],
              ["Taxable Value", taxable],
              [`SGST ${gstPercent / 2} %`, half],
              [`CGST ${gstPercent / 2} %`, half],
            ] as [string, number][]
          ).map(([label, v]) => (
            <tr key={label}>
              <td className="border border-black px-2 py-0.5 text-right">{label}</td>
              <td className="border border-black px-2 py-0.5 text-right w-40">{money(v)}</td>
            </tr>
          ))}
          <tr>
            <td className="border border-black px-2 py-0.5 text-right text-[13px]">Grand Total</td>
            <td className="border border-black px-2 py-0.5 text-right w-40 text-[13px]">{money(grand)}</td>
          </tr>
        </tbody>
      </table>

      <div className="grid grid-cols-[110px_1fr] border-b border-black">
        <div className="border-r border-black px-2 py-1 font-bold">Payment Terms:</div>
        <div className="px-2 py-1 font-semibold">{paymentTerms || "—"}</div>
      </div>
      <div className="grid grid-cols-[110px_1fr] border-b border-black">
        <div className="border-r border-black px-2 py-1 font-bold">Rs. in words</div>
        <div className="px-2 py-1 font-semibold">{rupeesInWords(grand)}</div>
      </div>
      <div className="border-b border-black px-2 py-1 text-center text-[10px] font-bold">
        Delivery Schedule : {paperDate(o.expectedDate)}
      </div>
      {o.notes && <div className="border-b border-black px-2 py-1 text-[11px]">Notes: {o.notes}</div>}

      <div className="grid grid-cols-3 items-end px-6 pt-10 pb-4 font-bold text-[11px]">
        <div>
          {o.createdBy?.name?.toUpperCase()}
          <div>Prepared By</div>
        </div>
        <div className="text-center">Checked By</div>
        <div className="text-right">Authorised Signatory</div>
      </div>
    </div>
  );
}
