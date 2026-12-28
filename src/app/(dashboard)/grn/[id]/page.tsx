"use client";

import { Fragment, use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, FileSpreadsheet, Pencil, Printer } from "lucide-react";
import { clsx } from "clsx";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { apiFetch, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { ordinal, shortDate } from "@/lib/format";
import { withPieces } from "@/lib/pieces";

interface Column {
  key: string;
  part: number;
  day: string;
  challanNo: string | null;
  total: number;
}
interface Item {
  materialId: string;
  description: string;
  unit: string;
  billingType: "billable" | "non-billable";
  referenceNo?: string;
  byColumn: Record<string, number>;
  piecesByColumn?: Record<string, number>;
  total: number;
  cumulative: number;
  cumulativeByPart: Record<string, number>;
  remark: string;
}
/** Pieces over a set of columns, only when every one of them that has goods has a count. */
function itemPieces(it: Item, keys: string[]) {
  const used = keys.filter((k) => it.byColumn[k] !== undefined);
  if (!used.length || used.some((k) => it.piecesByColumn?.[k] === undefined)) return undefined;
  return used.reduce((s, k) => s + it.piecesByColumn![k], 0);
}

interface LotInfo {
  key: string;
  day: string;
  challanNo: string | null;
  lines: number;
  quantity: number;
  part: number | null;
}
interface Grn {
  _id: string;
  grnNo: string;
  sequence: number;
  days: string[];
  lots?: string[];
  allLots?: LotInfo[];
  grnParts?: { index: number; lots: string[] }[];
  createdAt: string;
  createdBy?: { name: string } | null;
  summary: {
    project: { _id: string; projectId: string; name: string; location?: string; customer?: { companyName: string } };
    parts: { index: number; total: number; cumulativeTotal: number }[];
    columns: Column[];
    items: Item[];
    total: number;
    cumulativeTotal: number;
    billableTotal: number;
    nonBillableTotal: number;
  };
}

const paperDate = (day: string) => day.split("-").reverse().join("-");
const fmtNum = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const cell = "border border-black px-2 py-1.5";
const head = `${cell} bg-[#8EA9DB]`;
const yellow = `${cell} bg-[#FFFF00]`;
const blue = `${cell} bg-[#D9E1F2]`;

export default function GrnDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [state, setState] = useState<{ id: string; grn?: Grn; error?: string } | null>(null);
  const [filter, setFilter] = useState<"all" | "billable" | "non-billable">("all");
  const canCustomize = usePermission("goods_receipt.create");
  const [customizing, setCustomizing] = useState(false);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [savingCustom, setSavingCustom] = useState(false);
  const [customError, setCustomError] = useState("");

  useEffect(() => {
    let live = true;
    apiFetch(`/api/grns/${id}`)
      .then((j) => live && setState(j.success ? { id, grn: j.data } : { id, error: j.error?.message ?? "Could not load the GRN" }))
      .catch(() => live && setState({ id, error: "Network error" }));
    return () => {
      live = false;
    };
  }, [id]);

  const current = state && state.id === id ? state : null;
  const g = current?.grn;
  const s = g?.summary;
  const visibleItems = s ? (filter === "all" ? s.items : s.items.filter((it) => it.billingType === filter)) : [];
  const visibleTotal = visibleItems.reduce((sum, it) => sum + it.total, 0);
  const columnTotal = (key: string) => visibleItems.reduce((sum, it) => sum + (it.byColumn[key] ?? 0), 0);

  // Per-part layout (RA style): each part = its challan columns + This-GRN total + Cumulative.
  // In a billing-filtered view, parts/challans with none of that kind's goods disappear.
  const visibleParts = (s?.parts ?? [])
    .map((p) => {
      let cols = (s?.columns ?? []).filter((c) => c.part === p.index);
      if (filter !== "all") cols = cols.filter((c) => visibleItems.some((it) => it.byColumn[c.key] !== undefined));
      return { ...p, cols };
    })
    .filter((p) => p.cols.length > 0);
  type Seg = { type: "challan"; col: Column } | { type: "this"; part: number } | { type: "cum"; part: number };
  const segments: Seg[] = visibleParts.flatMap((p): Seg[] => [
    ...p.cols.map((col): Seg => ({ type: "challan", col })),
    { type: "this", part: p.index },
    { type: "cum", part: p.index },
  ]);
  const partKeysOf = (part: number) => visibleParts.find((p) => p.index === part)?.cols.map((c) => c.key) ?? [];
  const itemPartTotal = (it: Item, part: number) => partKeysOf(part).reduce((sum, k) => sum + (it.byColumn[k] ?? 0), 0);
  const totalCols = 3 + segments.length;
  const cumLabel = (idx: number) => {
    if (idx <= 0) return "1ST";
    const ords = Array.from({ length: idx + 1 }, (_, i) => ordinal(i + 1).toUpperCase()).join(", ");
    return ords.replace(/, ([^,]+)$/, " & $1");
  };

  function downloadExcel() {
    const a = document.createElement("a");
    a.href = `/api/grns/${id}/excel${filter !== "all" ? `?filter=${filter}` : ""}`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function print() {
    if (!g) return;
    const previous = document.title;
    document.title = `GRN ${g.grnNo}`;
    const restore = () => {
      document.title = previous;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
  }

  function openCustomize() {
    if (!g) return;
    const init: Record<string, string> = {};
    for (const l of g.allLots ?? []) init[l.key] = l.part == null ? "" : String(l.part);
    setAssignments(init);
    setCustomError("");
    setCustomizing(true);
  }

  async function saveCustomize() {
    if (!g || !s) return;
    setSavingCustom(true);
    setCustomError("");
    // Build the full desired parts arrangement (groups in part order, new part last).
    const byPart = new Map<string, string[]>();
    for (const l of g.allLots ?? []) {
      const v = assignments[l.key] ?? "";
      if (v === "") continue;
      const arr = byPart.get(v) ?? [];
      arr.push(l.key);
      byPart.set(v, arr);
    }
    const parts: string[][] = [];
    for (let i = 0; i < (g.grnParts ?? []).length; i++) {
      const keys = byPart.get(String(i));
      if (keys?.length) parts.push(keys);
    }
    const newKeys = byPart.get("new");
    if (newKeys?.length) parts.push(newKeys);
    if (!parts.length) {
      setSavingCustom(false);
      return setCustomError("Pick at least one challan to stay on this GRN.");
    }
    const res = await apiPatch("/api/grns", { project: s.project._id, parts });
    setSavingCustom(false);
    if (res.success === false) return setCustomError(res.error?.message ?? "Could not save the GRN arrangement.");
    const deletedIds: string[] = res.data?.deletedIds ?? [];
    setCustomizing(false);
    if (deletedIds.includes(g._id)) {
      router.push("/grn");
      return;
    }
    const fresh = await apiFetch(`/api/grns/${g._id}`);
    if (fresh.success) setState({ id, grn: fresh.data });
  }

  return (
    <div className="space-y-8">
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 8mm; }
          body * { visibility: hidden !important; }
          #grn-paper, #grn-paper * { visibility: visible !important; }
          #grn-paper { position: absolute; left: 0; top: 0; width: 100%; }
        }
      `}</style>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <button type="button" onClick={() => router.back()} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-500 hover:text-ink-900">
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
        <div className="flex gap-2">
          <div className="flex gap-1" role="group" aria-label="Show billable or non-billable only">
            {([
              ["all", "All"],
              ["billable", "Billable only"],
              ["non-billable", "Non-billable only"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={clsx("btn-ghost !py-1.5", filter === value && "!bg-ink-900 !text-paper-50")}
              >
                {label}
              </button>
            ))}
          </div>
          {canCustomize && g && (
            <Button variant="secondary" onClick={openCustomize}>
              <Pencil className="h-4 w-4" /> Customize GRN
            </Button>
          )}
          <Button variant="secondary" onClick={print} disabled={!g}>
            <Printer className="h-4 w-4" /> Print / PDF
          </Button>
          <Button onClick={downloadExcel} disabled={!g}>
            <FileSpreadsheet className="h-4 w-4" /> Download Excel
          </Button>
        </div>
      </div>

      {!current ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-3/4 bg-paper-200 animate-pulse" />
          ))}
        </div>
      ) : current.error || !g || !s ? (
        <p className="text-[13px] text-neg">{current.error}</p>
      ) : (
        <>
          <div className="print:hidden">
            <div className="text-[12px] text-ink-400 font-mono">{g.grnNo}</div>
            <h1 className="text-[22px] font-semibold text-ink-900">{ordinal(g.sequence)} GRN · {s.project.name}</h1>
            <p className="text-[13px] text-ink-500 mt-1">
              <Link href={`/projects/${s.project._id}`} className="link">
                {s.project.projectId}
              </Link>
              {s.project.customer ? ` · ${s.project.customer.companyName}` : ""} · Generated {shortDate(g.createdAt)}
              {g.createdBy ? ` by ${g.createdBy.name}` : ""} · {visibleItems.length} item{visibleItems.length === 1 ? "" : "s"}, {fmtNum(visibleTotal)} qty received
            </p>
          </div>

          <div id="grn-paper" className="overflow-x-auto bg-white text-black">
            <table className="w-full border-collapse text-[12px] font-semibold" style={{ fontFamily: "'Bookman Old Style', Georgia, serif" }}>
              <thead>
                <tr>
                  <th colSpan={totalCols} className={`${cell} text-[15px]`}>
                    {g.grnNo} — {ordinal(g.sequence).toUpperCase()} GRN — CHALLAN SUMMARY{filter === "billable" ? " — BILLABLE ONLY" : filter === "non-billable" ? " — NON-BILLABLE ONLY" : ""}
                  </th>
                </tr>
                <tr>
                  <th colSpan={totalCols} className={`${cell} bg-[#A9D08E]`}>
                    {[`${s.project.projectId} · ${s.project.name}`, s.project.customer?.companyName, s.project.location].filter(Boolean).join("   |   ")}
                  </th>
                </tr>
                <tr>
                  <th colSpan={2} className={head}>MATERIAL DESCRIPTION</th>
                  <th className={head}>UNITS</th>
                  {visibleParts.map((p) => (
                    <Fragment key={`head-${p.index}`}>
                      <th colSpan={p.cols.length} className={head}>
                        THIS QTY · {ordinal(p.index + 1).toUpperCase()} GRN
                      </th>
                      <th rowSpan={3} className={`${yellow} w-28`}>{ordinal(p.index + 1).toUpperCase()} GRN TOTAL</th>
                      <th rowSpan={3} className={`${yellow} w-28`}>TOTAL QTY FROM {cumLabel(p.index)} GRN</th>
                    </Fragment>
                  ))}
                </tr>
                <tr>
                  <th className={cell} />
                  <th className={`${cell} text-left`}>Challan No :</th>
                  <th className={cell} />
                  {segments.map((seg) =>
                    seg.type === "challan" ? (
                      <th key={seg.col.key} className={`${cell} font-mono`}>
                        {seg.col.challanNo ?? "—"}
                      </th>
                    ) : null,
                  )}
                </tr>
                <tr>
                  <th className={cell}>Sr. No.</th>
                  <th className={`${cell} text-left`}>Challan Date :</th>
                  <th className={cell} />
                  {segments.map((seg) =>
                    seg.type === "challan" ? (
                      <th key={seg.col.key} className={`${cell} whitespace-nowrap`}>
                        {paperDate(seg.col.day)}
                      </th>
                    ) : null,
                  )}
                </tr>
              </thead>
              <tbody>
                {visibleItems.length === 0 && (
                  <tr>
                    <td colSpan={totalCols} className={`${cell} text-center italic font-normal`}>
                      {filter === "all" ? "Nothing delivered on this GRN any more." : `No ${filter} items on this GRN.`}
                    </td>
                  </tr>
                )}
                {visibleItems.map((item, i) => (
                  <Fragment key={`${item.billingType}-${item.materialId}`}>
                    {filter === "all" && (i === 0 || visibleItems[i - 1].billingType !== item.billingType) && (
                      <tr>
                        <td colSpan={totalCols} className={`${blue} text-left font-semibold uppercase tracking-wide`}>
                          {item.billingType === "billable"
                            ? "A. Billable materials"
                            : "B. Non-billable materials — free of charge (no rates apply)"}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className={`${cell} text-center`}>{i + 1}</td>
                      <td className={cell}>{item.description}</td>
                      <td className={`${cell} text-center`}>{item.unit}</td>
                      {segments.map((seg) =>
                        seg.type === "challan" ? (
                          <td key={seg.col.key} className={`${cell} text-center`}>
                            {item.byColumn[seg.col.key] != null && withPieces(fmtNum(item.byColumn[seg.col.key]), itemPieces(item, [seg.col.key]))}
                          </td>
                        ) : seg.type === "this" ? (
                          <td key={`this-${seg.part}`} className={`${yellow} text-center`}>
                            {withPieces(fmtNum(itemPartTotal(item, seg.part)), itemPieces(item, visibleParts.find((p) => p.index === seg.part)?.cols.map((c) => c.key) ?? []))}
                          </td>
                        ) : (
                          <td key={`cum-${seg.part}`} className={`${yellow} text-center`}>
                            {fmtNum(item.cumulativeByPart[String(seg.part)] ?? 0)}
                          </td>
                        ),
                      )}
                    </tr>
                    {filter === "all" && (i === visibleItems.length - 1 || visibleItems[i + 1].billingType !== item.billingType) && (
                      <tr>
                        <td className={head} />
                        <td className={head}>
                          {item.billingType === "billable" ? "Subtotal — billable" : "Subtotal — non-billable (free)"}
                        </td>
                        <td className={head} />
                        {segments.map((seg) =>
                          seg.type === "challan" ? (
                            <td key={seg.col.key} className={`${head} text-center`}>
                              {fmtNum(visibleItems.filter((it) => it.billingType === item.billingType).reduce((sum, it) => sum + (it.byColumn[seg.col.key] ?? 0), 0))}
                            </td>
                          ) : seg.type === "this" ? (
                            <td key={`this-${seg.part}`} className={`${yellow} text-center`}>
                              {fmtNum(visibleItems.filter((it) => it.billingType === item.billingType).reduce((sum, it) => sum + itemPartTotal(it, seg.part), 0))}
                            </td>
                          ) : (
                            <td key={`cum-${seg.part}`} className={`${yellow} text-center`}>
                              {fmtNum(visibleItems.filter((it) => it.billingType === item.billingType).reduce((sum, it) => sum + (it.cumulativeByPart[String(seg.part)] ?? 0), 0))}
                            </td>
                          ),
                        )}
                      </tr>
                    )}
                  </Fragment>
                ))}
                <tr>
                  <td className={head} />
                  <td className={head}>TOTAL MATERIAL RECEIVED</td>
                  <td className={head} />
                  {segments.map((seg) =>
                    seg.type === "challan" ? (
                      <td key={seg.col.key} className={`${head} text-center`}>
                        {fmtNum(columnTotal(seg.col.key))}
                      </td>
                    ) : seg.type === "this" ? (
                      <td key={`this-${seg.part}`} className={`${yellow} text-center font-bold`}>
                        {fmtNum(visibleItems.reduce((sum, it) => sum + itemPartTotal(it, seg.part), 0))}
                      </td>
                    ) : (
                      <td key={`cum-${seg.part}`} className={`${yellow} text-center font-bold`}>
                        {fmtNum(visibleItems.reduce((sum, it) => sum + (it.cumulativeByPart[String(seg.part)] ?? 0), 0))}
                      </td>
                    ),
                  )}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      {g && s && customizing && (
        <Modal open onClose={() => !savingCustom && setCustomizing(false)} title={`Customize ${g.grnNo} — ${s.project.name}`} maxWidth="max-w-2xl">
          <div className="space-y-4">
            <p className="text-[13px] text-ink-500">
              Assign each challan to a part inside this single GRN — 1st GRN part, 2nd GRN part, and so on — or to a brand-new part, or leave it off the GRN.
              Any dates, any order; saving rearranges the parts of this GRN at once (a part left with no challans is removed).
            </p>
            <div className="max-h-80 divide-y divide-paper-200 overflow-y-auto border border-paper-200">
              {(g.allLots ?? []).map((lot) => (
                <div key={lot.key} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink-900">{lot.challanNo ?? "—"}</span>
                    <span className="block text-[11.5px] text-ink-400">
                      {shortDate(lot.day)} · {lot.lines} item{lot.lines === 1 ? "" : "s"} · currently {lot.part == null ? "no GRN" : `${ordinal(lot.part + 1)} GRN part`}
                    </span>
                  </span>
                  <span className="tnum text-[13px]">{fmtNum(lot.quantity)}</span>
                  <select
                    className="field !w-44 !py-1.5 !text-[12.5px]"
                    value={assignments[lot.key] ?? ""}
                    onChange={(e) => setAssignments((prev) => ({ ...prev, [lot.key]: e.target.value }))}
                    aria-label={`GRN part for challan ${lot.challanNo ?? lot.day}`}
                  >
                    <option value="">Not on this GRN</option>
                    {(g.grnParts ?? []).map((pg) => (
                      <option key={pg.index} value={String(pg.index)}>
                        {ordinal(pg.index + 1).toUpperCase()} GRN part
                      </option>
                    ))}
                    <option value="new">+ New part</option>
                  </select>
                </div>
              ))}
              {(g.allLots ?? []).length === 0 && <p className="px-3 py-3 text-center text-[12.5px] text-ink-400">No challan activity for this project yet.</p>}
            </div>
            {customError && <p className="text-[13px] text-neg">{customError}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCustomizing(false)} disabled={savingCustom}>
                Cancel
              </Button>
              <Button onClick={saveCustomize} disabled={savingCustom}>
                {savingCustom ? "Saving…" : "Save GRN arrangement"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
