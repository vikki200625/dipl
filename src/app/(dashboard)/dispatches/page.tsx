"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { FileText, FolderKanban, List, Plus, Search, Send, ShoppingCart } from "lucide-react";
import { KpiCard } from "@/components/ui/kpi-card";
import { ActiveChallansCard } from "@/components/challans/active-challans-card";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/modal";
import { Chip, type Tone } from "@/components/ui/status-badge";
import { PiecesInput } from "@/components/ui/pieces-input";
import { NewDispatchModal } from "@/components/inventory/new-dispatch-modal";
import { MaterialArrivedButton } from "@/components/projects/material-arrived-button";
import { apiFetch, apiPatch, apiPost } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inrText, priceBandText, qty, shortDate } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR, rowQty, withPieces } from "@/lib/pieces";
import { sumTexts } from "@/lib/exact-money";

interface Dispatch {
  _id: string;
  productId: string;
  quantity: number;
  pieces?: number;
  piecesFor?: number;
  rate: number;
  value: number;
  /** Exact rate / value as stored decimal text; absent on rows saved before exact values existed. */
  rateExact?: string;
  valueExact?: string;
  priceBands?: { rate: number; quantity: number; value: number; rateExact?: string; valueExact?: string }[];
  date: string;
  note?: string;
  deliveryStatus?: "requested" | "in_transit" | "delivered";
  expectedDate?: string;
  project?: { _id: string; projectId: string; name: string };
  material?: { _id: string; name: string; category: string; make?: string; size?: string; unit: string };
  available?: number;
  /** A requested row whose stock is already set aside. */
  reserved?: boolean;
  createdBy?: { name: string };
}

interface DateGroup {
  key: string; // yyyy-mm-dd
  date: string;
  project?: Dispatch["project"];
  rows: Dispatch[];
  total: number;
}

/** A row's value exactly as stored (text when present, else the saved number). */
const valueOf = (r: Dispatch) => r.valueExact ?? r.value;
/** Exact total of rows — summed from the stored values, nothing rounded. */
const totalText = (rows: Dispatch[]) => inrText(sumTexts(rows.map(valueOf)));

/** Can this pending row go out in full right now? */
const canSendNow = (r: Dispatch) => r.deliveryStatus === "requested" && (!!r.reserved || (r.available ?? 0) >= r.quantity);
/** The most of a pending row that can go out now. */
const maxSend = (r: Dispatch) => (r.reserved ? r.quantity : Math.min(r.quantity, r.available ?? 0));

const STATUS_META: Record<string, { label: string; tone: Tone }> = {
  delivered: { label: "Delivered", tone: "green" },
  in_transit: { label: "In transit", tone: "blue" },
  requested: { label: "Pending", tone: "amber" },
};
const STATUS_ORDER = ["delivered", "in_transit", "requested"] as const;

function DispatchStatus({ rows }: { rows: Dispatch[] }) {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const s = r.deliveryStatus ?? "requested";
    counts[s] = (counts[s] ?? 0) + 1;
  }
  const present = STATUS_ORDER.filter((s) => counts[s]);
  if (present.length === 0) return <span className="text-ink-300">—</span>;
  if (present.length === 1) return <Chip tone={STATUS_META[present[0]].tone}>{STATUS_META[present[0]].label}</Chip>;
  return (
    <div className="flex flex-wrap gap-1">
      {present.map((s) => (
        <Chip key={s} tone={STATUS_META[s].tone}>
          {counts[s]} {STATUS_META[s].label.toLowerCase()}
        </Chip>
      ))}
    </div>
  );
}

export default function DispatchesPage() {
  const canIssue = usePermission("inventory.issue");
  const canReceive = usePermission("inventory.receive");
  const canRequest = usePermission("purchase_request.create");
  const [searchInput, setSearchInput] = useState("");
  const [selectedKey, setSelectedKey] = useState<{ date: string; projectKey: string } | null>(null);
  const [groupByProject, setGroupByProject] = useState(true);
  const [rows, setRows] = useState<Dispatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendQtys, setSendQtys] = useState<Record<string, string>>({});
  const [sendPieces, setSendPieces] = useState<Record<string, string>>({});
  const [sendError, setSendError] = useState("");
  const [challanBusy, setChallanBusy] = useState(false);
  const [challanError, setChallanError] = useState("");
  const [today, setToday] = useState<{ lines: number; value: number; valueExact?: string; projects: number } | null>(null);
  const router = useRouter();

  function load() {
    apiFetch("/api/dispatches?limit=100&sort=-date").then((j) => {
      if (j.success) {
        setRows(j.data);
        setLoadError("");
      } else {
        setLoadError(j.error?.message ?? "Failed to load dispatches");
      }
      setLoading(false);
    });
    apiFetch("/api/dispatches/summary").then((j) => j.success && setToday(j.data.today));
  }

  const sendText = (r: Dispatch) => sendQtys[r._id] ?? String(maxSend(r));

  // Sends the typed quantity of each pending row; whatever is left stays pending.
  async function sendRequested(rows: Dispatch[]) {
    const items = rows.map((r) => ({ row: r, quantity: Number(sendText(r)) })).filter((i) => i.quantity !== 0);
    if (items.length === 0) return setSendError("Enter a quantity to send.");
    for (const { row, quantity } of items) {
      const name = row.material?.name ?? row.productId;
      if (!(quantity > 0)) return setSendError(`${name}: enter a valid quantity.`);
      if (parsePieces(sendPieces[row._id]) === null) return setSendError(`${name}: ${PIECES_ERROR}.`);
      if (quantity > maxSend(row)) return setSendError(`${name}: at most ${qty(maxSend(row), row.material?.unit ?? "")} can be sent now.`);
    }
    setSending(true);
    setSendError("");
    const res = await apiPatch("/api/dispatches/send", { items: items.map((i) => ({ id: i.row._id, quantity: i.quantity, pieces: sendPieces[i.row._id] })) });
    setSending(false);
    if (res.success === false) return setSendError(res.error?.message ?? "Could not send the selected dispatches");
    const failed = res.data?.failed ?? [];
    setSendQtys({});
    setSendPieces({});
    if (failed.length) setSendError(`${failed.length} of ${items.length} could not be sent: ${failed[0].message}`);
    // Sent rows now belong to today, so follow them there: that is where their challan is.
    else setSelectedKey((k) => (k ? { ...k, date: res.data.day } : k));
    load();
  }

  // Opens the challan for this project and day, generating it on first use.
  async function openChallan(projectId: string, date: string) {
    setChallanBusy(true);
    setChallanError("");
    const res = await apiPost("/api/challans", { project: projectId, date });
    setChallanBusy(false);
    if (res.success === false) return setChallanError(res.error?.message ?? "Could not open the challan.");
    router.push(`/challans/${res.data._id}`);
  }

  useEffect(() => {
    load();
  }, []);

  const q = searchInput.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      q
        ? rows.filter(
            (r) =>
              r.material?.name.toLowerCase().startsWith(q) ||
              r.productId.toLowerCase().startsWith(q) ||
              r.project?.name.toLowerCase().startsWith(q)
          )
        : rows,
    [rows, q]
  );

  // one row per calendar day — everything dispatched that day collapses together
  function byDate(items: Dispatch[]) {
    const map = new Map<string, DateGroup>();
    for (const r of items) {
      const day = r.date.slice(0, 10);
      const bucket = map.get(day) ?? { key: day, date: r.date, project: r.project, rows: [], total: 0 };
      bucket.rows.push(r);
      bucket.total += r.value;
      map.set(day, bucket);
    }
    return [...map.values()].sort((a, b) => b.key.localeCompare(a.key));
  }

  const projectGroups = useMemo(() => {
    const map = new Map<string, { project: Dispatch["project"]; rows: Dispatch[]; total: number }>();
    for (const r of filtered) {
      const key = r.project?._id ?? "unassigned";
      const bucket = map.get(key) ?? { project: r.project, rows: [], total: 0 };
      bucket.rows.push(r);
      bucket.total += r.value;
      map.set(key, bucket);
    }
    // newest on top: the project with the most recent dispatch leads
    const latest = (rows: Dispatch[]) => rows.reduce((m, r) => (r.date > m ? r.date : m), "");
    return [...map.values()]
      .map((g) => ({ ...g, latest: latest(g.rows) }))
      .sort((a, b) => b.latest.localeCompare(a.latest) || b.total - a.total)
      .map((g) => ({ ...g, days: byDate(g.rows) }));
  }, [filtered]);

  const flatDays = useMemo(() => byDate(filtered), [filtered]);

  // derived from live data, not a frozen snapshot — so confirming an arrival
  // from inside the popup is reflected right there, no reopening needed
  const selectedDay = useMemo(() => {
    if (!selectedKey) return null;
    const days = groupByProject
      ? projectGroups.find((g) => (g.project?._id ?? "unassigned") === selectedKey.projectKey)?.days ?? []
      : flatDays;
    return days.find((d) => d.key === selectedKey.date && (d.project?._id ?? "unassigned") === selectedKey.projectKey) ?? null;
  }, [selectedKey, groupByProject, projectGroups, flatDays]);

  const dayColumns: Column<DateGroup>[] = [
    {
      key: "date",
      label: "Date",
      render: (g) => <span className="text-[12.5px] text-ink-900 font-medium whitespace-nowrap">{shortDate(g.date)}</span>,
    },
    ...(groupByProject
      ? []
      : [
          {
            key: "project",
            label: "Project",
            render: (g: DateGroup) => (g.project ? <span className="font-medium text-ink-900">{g.project.name}</span> : <span className="text-ink-400">—</span>),
          } as Column<DateGroup>,
        ]),
    {
      key: "materials",
      label: "Materials",
      render: (g) => (
        <span className="text-ink-700">
          {g.rows.length} material{g.rows.length === 1 ? "" : "s"}
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      render: (g) => <DispatchStatus rows={g.rows} />,
    },
    {
      key: "expected",
      label: "Expected delivery",
      render: (g) => {
        const dates = [...new Set(g.rows.filter((r) => r.deliveryStatus === "requested" && r.expectedDate).map((r) => r.expectedDate!))];
        if (dates.length === 0) return <span className="text-ink-300">—</span>;
        dates.sort();
        return (
          <span className="text-[12.5px] text-ink-700 whitespace-nowrap">
            {shortDate(dates[0])}
            {dates.length > 1 && <span className="text-ink-400"> +{dates.length - 1}</span>}
          </span>
        );
      },
    },
    {
      key: "total",
      label: "Total value",
      className: "text-right",
      render: (g) => <span className="tnum font-semibold">{totalText(g.rows)}</span>,
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Inventory · site movements"
        title="Dispatched"
        description="One row per day — tap it to see every material sent out that day."
        actions={
          canIssue && (
            <Button onClick={() => setDispatching(true)}>
              <Plus className="h-4 w-4" /> Dispatch material
            </Button>
          )
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ActiveChallansCard />
        <KpiCard
          title="Dispatched today"
          value={today ? today.lines : "—"}
          icon={Send}
          subtitle={
            !today
              ? "Loading…"
              : today.lines > 0
                ? `${today.lines} material${today.lines === 1 ? "" : "s"} to ${today.projects} project${today.projects === 1 ? "" : "s"} · ${inrText(today.valueExact, today.value)}`
                : "Nothing dispatched yet today"
          }
          tone={today && today.lines > 0 ? "pos" : "default"}
        />
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative w-full lg:w-80">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
          <input
            type="text"
            placeholder="Search material, code or project…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="field !pl-8"
          />
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setGroupByProject(false)}
            className={clsx(
              "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
              !groupByProject ? "bg-ink-900 text-paper-50 border-ink-900" : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
            )}
          >
            <List className="h-3.5 w-3.5" /> Flat list
          </button>
          <button
            type="button"
            onClick={() => setGroupByProject(true)}
            className={clsx(
              "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
              groupByProject ? "bg-ink-900 text-paper-50 border-ink-900" : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
            )}
          >
            <FolderKanban className="h-3.5 w-3.5" /> By project
          </button>
        </div>
      </div>

      {loading ? (
        <div className="card-pad text-center text-[13px] text-ink-400">Loading…</div>
      ) : loadError ? (
        <div className="card-pad text-center text-[13px] text-red-600">{loadError}</div>
      ) : !groupByProject ? (
        <DataTable
          columns={dayColumns}
          data={flatDays}
          emptyMessage="Nothing has been dispatched yet."
          onRowClick={(g) => setSelectedKey({ date: g.key, projectKey: g.project?._id ?? "unassigned" })}
        />
      ) : projectGroups.length === 0 ? (
        <div className="card-pad text-center text-[13px] text-ink-400">Nothing has been dispatched yet.</div>
      ) : (
        <div className="space-y-6">
          {projectGroups.map((g) => (
            <section key={g.project?._id ?? "unassigned"}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div>
                  <h2 className="font-serif text-[18px] text-ink-900">{g.project?.name ?? "Unassigned"}</h2>
                  <p className="text-[12px] text-ink-500">
                    {g.rows.length} dispatch{g.rows.length === 1 ? "" : "es"} over {g.days.length} day{g.days.length === 1 ? "" : "s"} · {totalText(g.rows)}
                  </p>
                </div>
                {g.project && (
                  <Link href={`/procurement/new?destination=project&project=${g.project._id}`}>
                    <Button variant="secondary" size="sm">
                      <ShoppingCart className="h-3.5 w-3.5" /> Raise PO for {g.project.name}
                    </Button>
                  </Link>
                )}
              </div>
              <DataTable
                columns={dayColumns}
                data={g.days}
                emptyMessage=""
                onRowClick={(d) => setSelectedKey({ date: d.key, projectKey: d.project?._id ?? "unassigned" })}
              />
            </section>
          ))}
        </div>
      )}

      <Modal
        open={!!selectedKey}
        onClose={() => {
          setSelectedKey(null);
          setSendError("");
          setSendQtys({});
    setSendPieces({});
        }}
        title={selectedDay ? `Dispatched on ${shortDate(selectedDay.date)}` : "Dispatch detail"}
        maxWidth="max-w-3xl"
      >
        {selectedDay && (
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-paper-200">
              {selectedDay.project ? (
                <div className="min-w-0">
                  <div className="font-serif text-[17px] leading-tight text-ink-900 truncate">{selectedDay.project.name}</div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-ink-400">
                    <span className="font-mono">{selectedDay.project.projectId}</span>
                    <span>·</span>
                    <span>
                      {selectedDay.rows.length} material{selectedDay.rows.length === 1 ? "" : "s"}
                    </span>
                  </div>
                </div>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2 shrink-0">
                {canIssue && selectedDay.project && selectedDay.rows.some((r) => r.deliveryStatus === "in_transit" || r.deliveryStatus === "delivered") && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={challanBusy}
                    onClick={() => openChallan(selectedDay.project!._id, selectedDay.key)}
                  >
                    <FileText className="h-3.5 w-3.5" /> {challanBusy ? "Opening…" : "Challan"}
                  </Button>
                )}
                {(canReceive || canRequest) && selectedDay.project && <MaterialArrivedButton projectId={selectedDay.project._id} onArrived={load} />}
              </div>
            </div>
            {challanError && <p className="text-[12.5px] text-neg">{challanError}</p>}
            <div className="border border-paper-200">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px]">
                  <thead>
                    <tr>
                      <th className="th w-[38%]">Material</th>
                      <th className="th text-right">Qty</th>
                      <th className="th text-right">In stock</th>
                      <th className="th text-right">Rate</th>
                      <th className="th text-right">Value</th>
                      <th className="th">By</th>
                      <th className="th text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDay.rows.map((r) => (
                      <tr key={r._id} className="hover:bg-paper-100/60 transition-colors">
                        <td className="td">
                          <div className="text-[13px] font-medium text-ink-900">{r.material?.name ?? r.productId}</div>
                          <div className="mt-0.5 text-[11px] text-ink-400 font-mono">
                            {r.productId}
                            {r.material?.size && <span className="font-sans"> · {r.material.size}</span>}
                            {r.material?.make && <span className="font-sans"> · {r.material.make}</span>}
                            {!groupByProject && r.project && <span className="font-sans"> · {r.project.name}</span>}
                          </div>
                        </td>
                        <td className="tdn">
                          {r.pieces && r.quantity !== r.piecesFor ? (
                            <>
                              {qty(r.quantity, r.material?.unit ?? "")}
                              <div className="text-[11px] text-ink-400">of {withPieces(qty(r.piecesFor ?? 0, r.material?.unit ?? ""), r.pieces)}</div>
                            </>
                          ) : (
                            rowQty(r, r.material?.unit ?? "")
                          )}
                        </td>
                        <td className="tdn text-ink-400">
                          {qty(r.available ?? 0, r.material?.unit ?? "")}
                          {r.deliveryStatus === "requested" && r.reserved && (
                            <div className="text-[11px] whitespace-nowrap">+ {qty(r.quantity, r.material?.unit ?? "")} held for this</div>
                          )}
                        </td>
                        <td className="tdn whitespace-nowrap text-ink-500">
                          {priceBandText(r.priceBands) ??
                            (r.priceBands?.length === 1
                              ? inrText(r.priceBands[0].rateExact, r.priceBands[0].rate)
                              : inrText(r.rateExact, r.rate))}
                        </td>
                        <td className="tdn font-semibold text-ink-900">{inrText(r.valueExact, r.value)}</td>
                        <td className="td text-ink-500">{r.createdBy?.name ?? "—"}</td>
                        <td className="td text-right">
                          {r.deliveryStatus === "requested" ? (
                            <>
                              <Chip tone="amber">{r.reserved || canSendNow(r) ? "Pending" : "Pending · waiting for stock"}</Chip>
                              {canIssue && maxSend(r) > 0 && (
                                <label className="mt-1.5 flex items-center justify-end gap-1.5 text-[11px] text-ink-500">
                                  Send
                                  <input
                                    type="number"
                                    min={0}
                                    max={maxSend(r)}
                                    value={sendText(r)}
                                    onChange={(e) => setSendQtys((q) => ({ ...q, [r._id]: e.target.value }))}
                                    className="field !w-20 !px-2 !py-1 text-right"
                                    aria-label={`Quantity of ${r.material?.name ?? r.productId} to send`}
                                  />
                                </label>
                              )}
                              {canIssue && maxSend(r) > 0 && takesPieces(r.material?.unit, r.material?.name) && (
                                <div className="mt-1 flex justify-end">
                                  <PiecesInput
                                    name={r.material?.name ?? r.productId}
                                    value={sendPieces[r._id] ?? ""}
                                    onChange={(v) => setSendPieces((p) => ({ ...p, [r._id]: v }))}
                                    className="!w-20 !py-1"
                                  />
                                </div>
                              )}
                              {r.expectedDate && (
                                <div className="mt-1 text-[11px] text-ink-400 whitespace-nowrap">Expected {shortDate(r.expectedDate)}</div>
                              )}
                            </>
                          ) : r.deliveryStatus === "in_transit" ? (
                            <Chip tone="blue">In transit</Chip>
                          ) : (
                            <Chip tone="green">Delivered</Chip>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between gap-3 bg-paper-100 px-4 py-3 border-t border-paper-200">
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-500">
                  Total · {selectedDay.rows.length} line{selectedDay.rows.length === 1 ? "" : "s"}
                </span>
                <span className="font-serif text-[19px] text-ink-900 tnum">{totalText(selectedDay.rows)}</span>
              </div>
            </div>

            {sendError && <p className="text-[12.5px] text-neg" role="alert">{sendError}</p>}
            {canIssue && selectedDay.rows.some((r) => r.deliveryStatus === "requested" && maxSend(r) > 0) && (
              <div className="flex items-center justify-between gap-3 border-t border-paper-200 pt-3">
                <p className="text-[12px] text-ink-500">Anything you don&apos;t send stays pending.</p>
                <Button
                  size="sm"
                  onClick={() => sendRequested(selectedDay.rows.filter((r) => r.deliveryStatus === "requested" && maxSend(r) > 0))}
                  disabled={sending}
                >
                  <Send className="h-3.5 w-3.5" /> {sending ? "Dispatching…" : "Dispatch pending"}
                </Button>
              </div>
            )}

            {selectedDay.rows.some((r) => r.note) && (
              <div className="border-t border-paper-200 pt-3 space-y-1.5">
                <div className="text-[11px] uppercase tracking-wide text-ink-400">Notes</div>
                {selectedDay.rows
                  .filter((r) => r.note)
                  .map((r) => (
                    <p key={r._id} className="text-[12.5px] text-ink-700">
                      <span className="font-medium text-ink-900">{r.material?.name ?? r.productId}:</span> {r.note}
                    </p>
                  ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      <NewDispatchModal
        open={dispatching}
        onClose={() => setDispatching(false)}
        onDispatched={() => {
          setLoading(true);
          load();
        }}
      />
    </div>
  );
}
