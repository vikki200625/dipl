"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status-badge";
import { apiFetch } from "@/hooks/use-api";
import { inr, shortDate } from "@/lib/format";
import { rowQty } from "@/lib/pieces";

interface ChallanDetails {
  _id: string;
  challanNo: string;
  pending: boolean;
  dispatchDate: string;
  transportMode: string;
  vehicleNumber?: string;
  project: { projectId: string; name: string; location?: string };
  inTransit: number;
  /** Missing for a Project Manager. */
  value?: number;
  lines: {
    _id: string;
    productId: string;
    quantity: number;
    pieces?: number;
    piecesFor?: number;
    sendId?: string;
    deliveryStatus: "in_transit" | "delivered" | "requested";
    material: { name: string; make?: string; size?: string; unit: string } | null;
  }[];
}

function Status({ status }: { status: ChallanDetails["lines"][number]["deliveryStatus"] }) {
  if (status === "requested") return <Chip tone="amber">Requested</Chip>;
  if (status === "in_transit") return <Chip tone="blue">In transit</Chip>;
  return <Chip tone="green">Delivered</Chip>;
}

export default function ActiveChallanDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const [record, setRecord] = useState<{ id: string; data?: ChallanDetails; error?: string } | null>(null);

  useEffect(() => {
    let live = true;
    params.then(({ id }) => {
      apiFetch(`/api/challans/active/${encodeURIComponent(id)}`)
        .then((j) => {
          if (!live) return;
          setRecord(j.success ? { id, data: j.data } : { id, error: j.error?.message ?? "Could not load challan details." });
        })
        .catch(() => {
          if (live) setRecord({ id, error: "Network error" });
        });
    });
    return () => {
      live = false;
    };
  }, [params]);

  const c = record?.data;

  function downloadPdf() {
    if (!c) return;
    const previousTitle = document.title;
    document.title = c.pending ? `Material Requirements ${c.project.projectId}` : `Delivery Challan ${c.challanNo}`;
    const restoreTitle = () => {
      document.title = previousTitle;
      window.removeEventListener("afterprint", restoreTitle);
    };
    window.addEventListener("afterprint", restoreTitle);
    window.print();
  }

  return (
    <div className="space-y-5">
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 8mm; }
          body * { visibility: hidden !important; }
          #active-challan-paper, #active-challan-paper * { visibility: visible !important; }
          #active-challan-paper { position: absolute; left: 0; top: 0; width: 100%; }
        }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <button type="button" onClick={() => router.back()} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900">
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
        <Button onClick={downloadPdf} disabled={!c}>
          <Download className="h-4 w-4" /> Download PDF
        </Button>
      </div>

      {!record ? (
        <div className="card-pad text-[13px] text-ink-400">Loading challan details…</div>
      ) : record.error || !c ? (
        <div className="card-pad text-[13px] text-neg">{record.error ?? "Challan not found."}</div>
      ) : (
        <section id="active-challan-paper" className="card overflow-hidden print:rounded-none print:border-0 print:shadow-none">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-paper-200 px-5 py-4 print:border-black print:px-0 print:py-2">
            <div className="flex items-start gap-3">
              <FileText className="mt-1 h-5 w-5 shrink-0 text-ink-400 print:hidden" />
              <div>
                <div className="kicker">{c.pending ? "Requested materials" : "Delivery challan"}</div>
                <h1 className="mt-1 font-serif text-[25px] leading-tight text-ink-900 print:text-black">{c.project.name}</h1>
                <p className="mt-1 text-[12px] text-ink-500 print:text-black">
                  {c.project.projectId} · {shortDate(c.dispatchDate)}
                  {c.project.location ? ` · ${c.project.location}` : ""}
                  {!c.pending && c.transportMode ? ` · ${c.transportMode}${c.vehicleNumber ? ` · ${c.vehicleNumber}` : ""}` : ""}
                </p>
              </div>
            </div>
            <div className="text-right">
              {c.pending ? (
                <Chip tone="amber">{c.lines.length} requested, not dispatched</Chip>
              ) : (
                <Chip tone="blue">{c.inTransit} of {c.lines.length} in transit</Chip>
              )}
              <p className="mt-2 text-[12px] text-ink-500 print:text-black">{c.lines.length} products{c.value !== undefined && ` · Total ${inr(c.value)}`}</p>
            </div>
          </header>

          <div className="p-3 sm:p-5 print:p-0">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-paper-200 text-left print:border-black">
                  <th className="px-2 py-2 text-[10px] font-semibold uppercase tracking-wide text-ink-400 print:text-black">#</th>
                  <th className="px-2 py-2 text-[10px] font-semibold uppercase tracking-wide text-ink-400 print:text-black">Material / product</th>
                  <th className="px-2 py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-ink-400 print:text-black">Quantity</th>
                  <th className="px-2 py-2 text-right text-[10px] font-semibold uppercase tracking-wide text-ink-400 print:text-black">Status</th>
                </tr>
              </thead>
              <tbody>
                {c.lines.map((line, index) => (
                  <tr key={line._id} className="border-b border-paper-100 last:border-0 print:border-gray-300">
                    <td className="w-10 px-2 py-2 text-[11px] text-ink-400 print:text-black">{index + 1}</td>
                    <td className="px-2 py-2">
                      <div className="text-[12px] font-medium leading-tight text-ink-900 print:text-black">{line.material?.name ?? line.productId}</div>
                      <div className="mt-0.5 text-[10px] leading-tight text-ink-400 print:text-gray-700">
                        {[line.productId, line.material?.size, line.material?.make].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-[11px] font-medium text-ink-800 print:text-black">{rowQty(line, line.material?.unit ?? "")}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right print:text-black">
                      <span className="hidden print:inline text-[10px] capitalize">{line.deliveryStatus.replace("_", " ")}</span>
                      <span className="print:hidden"><Status status={line.deliveryStatus} /></span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
