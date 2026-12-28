"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, FolderKanban, Pencil, Trash2, Warehouse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { KpiCard } from "@/components/ui/kpi-card";
import { apiFetch, apiDelete } from "@/hooks/use-api";
import { useAssignedProjects, usePermission, useUserRole } from "@/hooks/use-permission";
import { PO_LETTERHEAD } from "@/config/brand";
import { qtyDual, shortDate } from "@/lib/format";
import { mergeSends, rowQty } from "@/lib/pieces";
import { NewTransferModal } from "@/components/transfers/new-transfer-modal";

interface TransferLine {
  material: string;
  productId: string;
  name: string;
  make?: string;
  size?: string;
  unit: string;
  countedUnit?: string;
  countedUnitSize?: number;
  quantity: number;
  pieces?: number;
  piecesFor?: number;
  sendId?: string;
  rate: number;
  value: number;
  billingType?: "billable" | "non-billable";
}

interface ProjectRef {
  _id: string;
  projectId: string;
  name: string;
  location?: string;
}

export interface StockTransfer {
  _id: string;
  transferNo: string;
  date: string;
  createdAt: string;
  fromType: "project" | "inventory";
  fromProject?: ProjectRef | null;
  toType: "project" | "inventory";
  toProject?: ProjectRef | null;
  lines: TransferLine[];
  totalValue: number;
  /** Challan number generated when destination is a project. */
  challanNo?: string;
  senderName?: string;
  senderPhone?: string;
  receiverName?: string;
  receiverPhone?: string;
  notes?: string;
  createdBy?: { name: string } | null;
}

const paperDate = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, ".");

const cell = "border border-black px-2 py-1";

function partyLabel(type: "project" | "inventory", project?: ProjectRef | null) {
  if (type === "inventory") return "DIPL Godown";
  return project ? `${project.projectId} · ${project.name}` : "—";
}

/** Downloads the paper version as a PDF through the browser's print dialog. */
function download(t: StockTransfer) {
  const previous = document.title;
  document.title = `Stock Transfer ${t.transferNo}`;
  const restore = () => {
    document.title = previous;
    window.removeEventListener("afterprint", restore);
  };
  window.addEventListener("afterprint", restore);
  window.print();
}

export function TransferDocument({ transferId }: { transferId: string }) {
  const router = useRouter();
  const mayTransfer = usePermission("inventory.transfer");
  const role = useUserRole();
  const assigned = useAssignedProjects();
  const [state, setState] = useState<{ id: string; transfer?: StockTransfer; error?: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  function load() {
    apiFetch(`/api/stock-transfers/${transferId}`).then((j) => {
      setState(j.success ? { id: transferId, transfer: j.data } : { id: transferId, error: j.error?.message ?? "Could not load the transfer" });
    });
  }

  useEffect(() => {
    let live = true;
    apiFetch(`/api/stock-transfers/${transferId}`)
      .then((j) => {
        if (!live) return;
        setState(j.success ? { id: transferId, transfer: j.data } : { id: transferId, error: j.error?.message ?? "Could not load the transfer" });
      })
      .catch(() => {
        if (live) setState({ id: transferId, error: "Network error" });
      });
    return () => {
      live = false;
    };
  }, [transferId]);

  const current = state && state.id === transferId ? state : null;
  const t = current?.transfer;
  // Project Managers can change only transfers out of their own projects (same rule as the server).
  const canTransfer =
    mayTransfer &&
    (role !== "PROJECT_MANAGER" ||
      (!!t?.fromProject && assigned.includes(t.fromProject._id) && (!t.toProject || assigned.includes(t.toProject._id))));
  // On paper the price batches of one counted pipe send print as a single line: "63 MTR (10 pc)".
  const paperLines = mergeSends(t?.lines ?? []);
  const paperRows = Math.max(5, paperLines.length);

  async function confirmDeleteTransfer() {
    setDeleting(true);
    setDeleteError("");
    const res = await apiDelete(`/api/stock-transfers/${transferId}`);
    setDeleting(false);
    if (res.success === false) {
      setDeleteError(res.error?.message ?? "Could not delete this transfer");
      return;
    }
    router.push("/transfers");
  }

  return (
    <div className="space-y-8">
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body * { visibility: hidden !important; }
          #transfer-paper, #transfer-paper * { visibility: visible !important; }
          #transfer-paper { position: absolute; left: 0; top: 0; width: 100%; }
        }
      `}</style>

      <div className="space-y-8 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => router.back()} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900">
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
          <div className="flex items-center gap-2">
            {canTransfer && t && (
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  <Pencil className="h-4 w-4" /> Edit
                </Button>
                <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="h-4 w-4" /> Delete
                </Button>
              </>
            )}
            <Button onClick={() => t && download(t)} disabled={!t}>
              <Download className="h-4 w-4" /> Download PDF
            </Button>
          </div>
        </div>

        {!current ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
            ))}
          </div>
        ) : current.error || !t ? (
          <p className="text-[13px] text-neg">{current.error}</p>
        ) : (
          <>
            <div className="card-pad">
              <div className="kicker">Stock transfer</div>
              <h1 className="mt-1 font-serif text-[30px] sm:text-[38px] leading-[1.1] tracking-tight text-ink-900">{t.transferNo}</h1>
              <p className="mt-1 text-[13px] text-ink-500">{shortDate(t.date)}{t.createdBy?.name ? ` · recorded by ${t.createdBy.name}` : ""}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <KpiCard title="Items" value={t.lines.length} subtitle={`${t.lines.reduce((s, l) => s + l.quantity, 0)} units moved`} />
              <KpiCard
                title="From"
                value={t.fromType === "inventory" ? "DIPL Godown" : t.fromProject?.projectId ?? "Project"}
                subtitle={t.fromType === "inventory" ? "Warehouse" : t.fromProject?.name}
                icon={t.fromType === "inventory" ? Warehouse : FolderKanban}
              />
              <KpiCard
                title="To"
                value={t.toType === "inventory" ? "DIPL Godown" : t.toProject?.projectId ?? "Project"}
                subtitle={t.toType === "inventory" ? "Warehouse" : t.toProject?.name}
                icon={t.toType === "inventory" ? Warehouse : FolderKanban}
              />
            </div>

            {(t.senderName || t.senderPhone || t.receiverName || t.receiverPhone) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {(t.senderName || t.senderPhone) && (
                  <div className="card-pad">
                    <div className="kicker">Sent by</div>
                    <p className="mt-1 text-[14px] text-ink-900">{t.senderName || "—"}</p>
                    {t.senderPhone && <p className="text-[12.5px] text-ink-500">{t.senderPhone}</p>}
                  </div>
                )}
                {(t.receiverName || t.receiverPhone) && (
                  <div className="card-pad">
                    <div className="kicker">Received by</div>
                    <p className="mt-1 text-[14px] text-ink-900">{t.receiverName || "—"}</p>
                    {t.receiverPhone && <p className="text-[12.5px] text-ink-500">{t.receiverPhone}</p>}
                  </div>
                )}
              </div>
            )}

            <section className="card overflow-hidden">
              <div className="px-5 py-4 border-b border-paper-200">
                <h2 className="font-serif text-[20px] text-ink-900">Materials moved</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px]">
                  <thead>
                    <tr>
                      <th className="th w-10">#</th>
                      <th className="th">Description</th>
                      <th className="th text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.lines.map((l, i) => (
                      <tr key={l.material}>
                        <td className="td text-ink-400">{i + 1}</td>
                        <td className="td">
                          <div className="font-medium text-ink-900">
                            {l.name}
                            {l.make ? ` / ${l.make}` : ""}
                            {l.billingType === "non-billable" && <span className="ml-1.5 text-pos">· non-billable</span>}
                          </div>
                          <div className="font-mono text-[11.5px] text-ink-400">
                            {l.productId}
                            {l.size && ` · ${l.size}`}
                          </div>
                        </td>
                        <td className="tdn">{l.pieces ? rowQty(l, l.unit) : qtyDual(l.quantity, l.unit, l.name, l.countedUnit, l.countedUnitSize)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-paper-200 px-5 py-3 text-[13px]">
                {t.fromProject || t.toProject ? (
                  <Link href={`/projects/${(t.fromProject ?? t.toProject)!._id}`} className="link">
                    {partyLabel(t.fromType, t.fromProject)} → {partyLabel(t.toType, t.toProject)}
                  </Link>
                ) : (
                  <span className="text-ink-400">{partyLabel(t.fromType, t.fromProject)} → {partyLabel(t.toType, t.toProject)}</span>
                )}
              </div>
            </section>
            {t.notes && <p className="text-[13px] text-ink-500">{t.notes}</p>}
          </>
        )}
      </div>

      {/* ── Paper version: shown only when printing / saving as PDF ── */}
      {t && (
        <div id="transfer-paper" className="hidden print:block mx-auto w-full max-w-[900px] bg-white text-black border-2 border-black text-[12px] leading-snug">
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
            <div className="text-center font-bold py-1 border-r border-black self-end">STOCK TRANSFER NOTE</div>
            <div className="font-bold">
              <div className="px-2 py-0.5 border-b border-black">Transfer No. {t.transferNo}</div>
              {t.challanNo && <div className="px-2 py-0.5 border-b border-black">Challan No. {t.challanNo}</div>}
              <div className="px-2 py-0.5">Date:-{paperDate(t.date)}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 border-b border-black">
            <div className="border-r border-black p-2 space-y-1">
              <div className="font-bold underline">Transferred From</div>
              <div><b>{partyLabel(t.fromType, t.fromProject)}</b></div>
              {t.fromType === "project" && t.fromProject?.location && <div>{t.fromProject.location}</div>}
              {t.fromType === "inventory" && <div>{PO_LETTERHEAD.address}</div>}
              {t.senderName && <div>Sent by: {t.senderName}</div>}
              {t.senderPhone && <div>Phone: {t.senderPhone}</div>}
            </div>
            <div className="p-2 space-y-1">
              <div className="font-bold underline">Transferred To</div>
              <div><b>{partyLabel(t.toType, t.toProject)}</b></div>
              {t.toType === "project" && t.toProject?.location && <div>{t.toProject.location}</div>}
              {t.toType === "inventory" && <div>{PO_LETTERHEAD.address}</div>}
              {t.receiverName && <div>Received by: {t.receiverName}</div>}
              {t.receiverPhone && <div>Phone: {t.receiverPhone}</div>}
            </div>
          </div>

          <table className="w-full border-collapse">
            <thead>
              <tr className="font-bold text-[13px]">
                <th className={`${cell} w-12`}>Sr.No</th>
                <th className={cell}>Material Description</th>
                <th className={`${cell} w-20`}>Size</th>
                <th className={`${cell} w-14`}>Unit</th>
                <th className={`${cell} w-24`}>Quantity</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: paperRows }).map((_, i) => {
                const l = paperLines[i];
                return (
                  <tr key={i} className="h-8 align-top">
                    <td className={`${cell} text-center`}>{l ? i + 1 : ""}</td>
                    <td className={`${cell} text-center`}>{l ? `${l.name}${l.make ? ` / ${l.make}` : ""}` : ""}</td>
                    <td className={`${cell} text-center`}>{l?.size}</td>
                    <td className={`${cell} text-center`}>{l?.unit}</td>
                    <td className={`${cell} text-center`}>{l?.pieces ? rowQty(l) : l?.quantity}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {t.notes && <div className="border-b border-black px-2 py-1 text-[11px]">Notes: {t.notes}</div>}

          <div className="grid grid-cols-3 items-end px-6 pt-10 pb-4 font-bold text-[11px]">
            <div>
              {t.createdBy?.name?.toUpperCase()}
              <div>Prepared By</div>
            </div>
            <div className="text-center">Received By</div>
            <div className="text-right">Authorised Signatory</div>
          </div>
        </div>
      )}

      {t && (
        <NewTransferModal
          open={editing}
          onClose={() => setEditing(false)}
          editing={{
            _id: t._id,
            fromType: t.fromType,
            fromProject: t.fromProject,
            toType: t.toType,
            toProject: t.toProject,
            lines: mergeSends(t.lines).map((l) => ({
              material: l.material,
              productId: l.productId,
              name: l.name,
              make: l.make,
              size: l.size,
              unit: l.unit,
              countedUnit: l.countedUnit,
              countedUnitSize: l.countedUnitSize,
              quantity: l.quantity,
              pieces: l.pieces,
              billingType: l.billingType,
            })),
            senderName: t.senderName,
            senderPhone: t.senderPhone,
            receiverName: t.receiverName,
            receiverPhone: t.receiverPhone,
            notes: t.notes,
          }}
          onCreated={() => {
            setEditing(false);
            load();
          }}
        />
      )}

      <Modal open={confirmDelete} onClose={() => !deleting && setConfirmDelete(false)} title="Delete transfer" maxWidth="max-w-sm">
        <p className="text-[13px] text-ink-600">
          This deletes the transfer and reverses its stock movement. This can&rsquo;t be undone, and only works if nothing has happened since (like the
          material being consumed or moved on).
        </p>
        {deleteError && <p className="mt-2 text-[13px] text-neg">{deleteError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmDelete(false)} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={confirmDeleteTransfer} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
