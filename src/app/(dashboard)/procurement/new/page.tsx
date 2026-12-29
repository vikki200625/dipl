"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { clsx } from "clsx";
import {
  ArrowLeft,
  Plus,
  Search,
  Trash2,
  List,
  Building2,
  Phone,
  Mail,
  MapPin,
  X,
  CheckCircle2,
  PackageSearch,
  AlertTriangle,
  FileStack,
  Hash,
} from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { FormInput, FormSelect, FormTextarea } from "@/components/ui/form-field";
import { VendorModal } from "@/components/procurement/vendor-modal";
import { Modal } from "@/components/ui/modal";
import { apiFetch, apiFetchAll, apiPost, apiPatch } from "@/hooks/use-api";
import { usePermission } from "@/hooks/use-permission";
import { inrExact, inrRate, qtyDual, r2 } from "@/lib/format";
import { parsePieces, takesPieces, PIECES_ERROR } from "@/lib/pieces";
import { matchesSearch } from "@/lib/search";
import { setNavigationGuard } from "@/lib/unsaved-guard";

/* ── types ── */
interface Vendor {
  _id: string;
  vendorName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  gst?: string;
}

interface MaterialOption {
  _id: string;
  productId: string;
  name: string;
  category: string;
  make?: string;
  size?: string;
  unit: string;
  billingType?: "billable" | "non-billable";
  countedUnit?: string;
  countedUnitSize?: number;
  /** Free stock in the godown right now (quantity is everything ever received). */
  available: number;
  purchasePrice: number;
  mrp?: number;
}

interface ProjectOption {
  _id: string;
  projectId: string;
  name: string;
}

interface OrderLine {
  material: string;
  productId: string;
  name: string;
  size?: string;
  unit: string;
  quantity: string;
  /** Pipe only: pieces, typed by hand beside the metres. */
  pieces: string;
  rate: string;
  billingType: "billable" | "non-billable";
  /** Free-text note typed against this line — e.g. "25 MTR X 22 ROLL" — printed under the item description on the PO. */
  remark: string;
}

/* ── unsaved-order draft (survives leaving the page) ── */
interface PoForm {
  vendorId: string;
  lines: OrderLine[];
  orderDate: string;
  expectedDate: string;
  destination: "inventory" | "project";
  contactPerson: string;
  contactNumber: string;
  projectId: string;
  notes: string;
  freight: string;
  gstPercent: string;
  paymentTerms: string;
}

const DRAFT_KEY = "dipl-po-draft";

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeForm(d: Partial<PoForm>): PoForm {
  return {
    vendorId: d.vendorId || "",
    lines: Array.isArray(d.lines) ? d.lines.map((l) => ({ ...l, remark: l.remark ?? "", pieces: l.pieces ?? "" })) : [],
    orderDate: d.orderDate || todayISO(),
    expectedDate: d.expectedDate || "",
    destination: d.destination === "project" ? "project" : "inventory",
    contactPerson: d.contactPerson || "",
    contactNumber: d.contactNumber || "",
    projectId: d.projectId || "",
    notes: d.notes || "",
    freight: d.freight || "",
    gstPercent: d.gstPercent || "18",
    paymentTerms: d.paymentTerms || "",
  };
}

const snapshotOf = (f: PoForm) =>
  JSON.stringify([
    f.vendorId,
    f.lines,
    f.orderDate,
    f.expectedDate,
    f.destination,
    f.contactPerson,
    f.contactNumber,
    f.projectId,
    f.notes,
    f.freight,
    f.gstPercent,
    f.paymentTerms,
  ]);

/* ── small helper: numbered step label for each section ── */
function StepHeader({
  step,
  title,
  description,
  done,
  actions,
}: {
  step: number;
  title: string;
  description?: string;
  done?: boolean;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-1">
      <div className="flex items-start gap-3">
        <div
          className={clsx(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold mt-0.5 transition-colors",
            done ? "bg-pos text-paper-50" : "bg-ink-900 text-paper-50"
          )}
        >
          {done ? <CheckCircle2 className="h-4 w-4" /> : step}
        </div>
        <div>
          <h2 className="font-serif text-[20px] leading-tight text-ink-900">{title}</h2>
          {description && <p className="mt-0.5 text-[12.5px] text-ink-500">{description}</p>}
        </div>
      </div>
      {actions}
    </div>
  );
}

export default function NewPrimaryOrderPage() {
  return (
    <Suspense fallback={null}>
      <NewPrimaryOrderForm />
    </Suspense>
  );
}

interface RestockLine {
  material: string;
  productId: string;
  name: string;
  unit: string;
  quantity: number;
  rate: number;
  billingType?: "billable" | "non-billable";
}

function parseRestockParam(raw: string | null): OrderLine[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as RestockLine[];
    return parsed.map((p) => ({
      material: p.material,
      productId: p.productId,
      name: p.name,
      unit: p.unit,
      quantity: String(p.quantity),
      pieces: "",
      rate: p.rate ? String(p.rate) : "",
      billingType: p.billingType === "non-billable" ? "non-billable" : "billable",
      remark: "",
    }));
  } catch {
    return [];
  }
}

function NewPrimaryOrderForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get("edit");

  /* vendor */
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [vendorId, setVendorId] = useState("");
  const vendor = vendors.find((v) => v._id === vendorId);
  const [vendorSearch, setVendorSearch] = useState("");
  const canAddVendor = usePermission("vendor.create");
  const [vendorsError, setVendorsError] = useState("");
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [vendorHighlighted, setVendorHighlighted] = useState(0);
  const vendorBoxRef = useRef<HTMLDivElement>(null);

  /* material picking */
  const [mode, setMode] = useState<"browse" | "search">("search");
  const [searchInput, setSearchInput] = useState("");
  const [searchResults, setSearchResults] = useState<MaterialOption[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [highlighted, setHighlighted] = useState(0);
  const [browseList, setBrowseList] = useState<MaterialOption[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseFilter, setBrowseFilter] = useState("");
  const searchBoxRef = useRef<HTMLDivElement>(null);

  /* order lines — pre-filled when arriving from the low-stock alert via ?restock= */
  const [restockCount] = useState(() => (editId ? 0 : parseRestockParam(searchParams.get("restock")).length));
  const [lines, setLines] = useState<OrderLine[]>(() => (editId ? [] : parseRestockParam(searchParams.get("restock"))));
  const [justAdded, setJustAdded] = useState<string | null>(null);

  /* godown stock of every material on the order, whichever way the line got here (search, draft, restock, edit) */
  const [stock, setStock] = useState<Record<string, number>>({});
  const lineIds = lines.map((l) => l.material).join(",");
  useEffect(() => {
    if (!lineIds) return;
    let live = true;
    apiFetch(`/api/materials/stock?ids=${lineIds}`).then((j) => {
      if (live && j.success) setStock(j.data);
    });
    return () => {
      live = false;
    };
  }, [lineIds]);

  /* destination — defaults can arrive pre-set from the low-stock alert via ?destination=&project= */
  const [orderDate, setOrderDate] = useState(todayISO());
  const [expectedDate, setExpectedDate] = useState("");
  const [destination, setDestination] = useState<"inventory" | "project">(
    () => (searchParams.get("destination") === "project" ? "project" : "inventory")
  );
  const [contactPerson, setContactPerson] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState(() => searchParams.get("project") ?? "");
  const [notes, setNotes] = useState("");
  const [freight, setFreight] = useState("");
  const [gstPercent, setGstPercent] = useState("18");
  const [paymentTerms, setPaymentTerms] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);
  const [editLoading, setEditLoading] = useState(!!editId);

  /* ── unsaved-work guard + resumable draft ── */
  const [draftRestored, setDraftRestored] = useState(false);
  const [guardOpen, setGuardOpen] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  const form: PoForm = {
    vendorId, lines, orderDate, expectedDate, destination, contactPerson, contactNumber, projectId,
    notes, freight, gstPercent, paymentTerms,
  };
  const formSnapshot = snapshotOf(form);
  const [baseline, setBaseline] = useState(formSnapshot);
  const draftDirty = formSnapshot !== baseline;
  const dirtyRef = useRef(draftDirty);
  useEffect(() => { dirtyRef.current = draftDirty; }, [draftDirty]);

  function applyForm(f: PoForm) {
    setVendorId(f.vendorId);
    setLines(f.lines);
    setOrderDate(f.orderDate);
    setExpectedDate(f.expectedDate);
    setDestination(f.destination);
    setContactPerson(f.contactPerson);
    setContactNumber(f.contactNumber);
    setProjectId(f.projectId);
    setNotes(f.notes);
    setFreight(f.freight);
    setGstPercent(f.gstPercent);
    setPaymentTerms(f.paymentTerms);
  }

  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form, savedAt: new Date().toISOString() }));
    } catch {
      /* storage unavailable — navigation still proceeds */
    }
    setBaseline(formSnapshot);
  }

  function discardDraft() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignore */
    }
    const empty = normalizeForm({});
    applyForm(empty);
    setBaseline(snapshotOf(empty));
    setDraftRestored(false);
  }

  /* Restore a previously drafted order when the page opens (new orders only). */
  useEffect(() => {
    if (editId) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(DRAFT_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    let saved: Partial<PoForm>;
    try {
      saved = JSON.parse(raw) as Partial<PoForm>;
    } catch {
      return;
    }
    const restored = normalizeForm(saved);
    queueMicrotask(() => {
      applyForm(restored);
      setBaseline(snapshotOf(restored));
      setDraftRestored(true);
    });
  }, [editId]);

  /* Intercept in-app links and offer a draft prompt while the form is dirty. */
  useEffect(() => {
    if (editId) {
      setNavigationGuard(null);
      return;
    }
    setNavigationGuard((href) => {
      if (!dirtyRef.current) {
        router.push(href);
        return;
      }
      setPendingHref(href);
      setGuardOpen(true);
    });
    return () => setNavigationGuard(null);
  }, [router, editId]);

  useEffect(() => {
    if (editId) return;
    function onClick(e: MouseEvent) {
      if (!dirtyRef.current || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const target = e.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      setPendingHref(url.pathname + url.search + url.hash);
      setGuardOpen(true);
    }
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    }
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [editId]);

  function finishGuard(keepDraft: boolean) {
    const href = pendingHref;
    if (keepDraft) saveDraft();
    else discardDraft();
    setGuardOpen(false);
    setPendingHref(null);
    if (href) router.push(href);
  }

  /* ── load vendors + projects once ── */
  useEffect(() => {
    apiFetch("/api/vendors?limit=200&sort=vendorName").then((j) =>
      j.success ? setVendors(j.data) : setVendorsError(j.error?.message ?? "Could not load vendors")
    );
    apiFetch("/api/projects?limit=200&sort=name").then((j) => j.success && setProjects(j.data));
  }, []);

  /* ── edit mode: load the existing order into the form ── */
  useEffect(() => {
    if (!editId) return;
    let live = true;
    apiFetch(`/api/primary-orders/${editId}`).then((j) => {
      if (!live) return;
      if (!j.success) {
        setError(j.error?.message ?? "Could not load the order");
        setEditLoading(false);
        return;
      }
      const o = j.data;
      const filled: PoForm = {
        vendorId: typeof o.vendor === "string" ? o.vendor : o.vendor?._id ?? "",
        lines: (Array.isArray(o.lines) ? o.lines : []).map((l: { material: string | { _id: string }; productId: string; name: string; size?: string; unit: string; quantity: number; pieces?: number; rate: number; billingType?: string; remark?: string }) => ({
          material: typeof l.material === "string" ? l.material : l.material?._id,
          productId: l.productId,
          name: l.name,
          size: l.size ?? "",
          unit: l.unit,
          quantity: String(l.quantity),
          pieces: l.pieces ? String(l.pieces) : "",
          rate: String(l.rate),
          billingType: l.billingType === "non-billable" ? "non-billable" : "billable",
          remark: l.remark ?? "",
        })),
        orderDate: String(o.orderDate ?? o.createdAt ?? "").slice(0, 10),
        expectedDate: String(o.expectedDate ?? "").slice(0, 10),
        destination: o.destination === "project" ? "project" : "inventory",
        contactPerson: o.contactPerson ?? "",
        contactNumber: o.contactNumber ?? "",
        projectId: typeof o.project === "string" ? o.project : o.project?._id ?? "",
        notes: o.notes ?? "",
        freight: o.freight != null ? String(o.freight) : "",
        gstPercent: o.gstPercent != null ? String(o.gstPercent) : "18",
        paymentTerms: o.paymentTerms ?? "",
      };
      applyForm(filled);
      setBaseline(snapshotOf(filled));
      setEditLoading(false);
    }).catch(() => {
      if (!live) return;
      setError("Network error");
      setEditLoading(false);
    });
    return () => { live = false; };
  }, [editId]);

  /* ── browse: load full material list when toggled on ── */
  useEffect(() => {
    if (mode !== "browse") return;
    let cancelled = false;
    queueMicrotask(() => !cancelled && setBrowseLoading(true));
    apiFetchAll("/api/materials?sort=name").then((j) => {
      if (cancelled) return;
      if (j.success) setBrowseList(j.data);
      setBrowseLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  /* ── search: debounced suggestions ── */
  useEffect(() => {
    if (mode !== "search" || !searchInput.trim()) {
      queueMicrotask(() => setSearchResults([]));
      return;
    }
    const t = setTimeout(() => {
      // Contains-match (server-side, per token): "c" or "reducer" must surface
      // every catalogue item containing it — fetch a deep ranked page (exact
      // code first) and show the total; Browse-all lists the remainder.
      apiFetch(`/api/materials?search=${encodeURIComponent(searchInput.trim())}&limit=100`).then((j) => {
        if (j.success) {
          setSearchResults(j.data);
          setSearchTotal(j.pagination?.total ?? j.data.length);
          setHighlighted(0);
        }
      });
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput, mode]);

  /* ── close search dropdown on outside click ── */
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchResults([]);
      }
      if (vendorBoxRef.current && !vendorBoxRef.current.contains(e.target as Node)) {
        setVendorSearch("");
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  /* ── vendor suggestions, filtered client-side (vendor list is small) ── */
  const vendorResults = useMemo(() => {
    const q = vendorSearch.trim().toLowerCase();
    if (!q) return [];
    return vendors
      .filter(
        (v) =>
          v.vendorName.toLowerCase().startsWith(q) ||
          v.contactPerson?.toLowerCase().startsWith(q) ||
          v.city?.toLowerCase().startsWith(q)
      )
      .slice(0, 10);
  }, [vendors, vendorSearch]);

  function selectVendor(v: Vendor) {
    setVendorId(v._id);
    setVendorSearch("");
  }

  function handleVendorSearchChange(value: string) {
    setVendorSearch(value);
    setVendorHighlighted(0);
  }

  function handleVendorKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (vendorResults.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setVendorHighlighted((h) => Math.min(h + 1, vendorResults.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setVendorHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      selectVendor(vendorResults[vendorHighlighted]);
    } else if (e.key === "Escape") {
      setVendorSearch("");
    }
  }

  /* ── add a material to the order lines ── */
  function addLine(m: MaterialOption) {
    setLines((prev) => {
      if (prev.some((l) => l.material === m._id)) return prev; // already added
      return [
        ...prev,
        {
          material: m._id,
          productId: m.productId,
          name: m.name + (m.size ? ` · ${m.size}` : ""),
          size: m.size ?? "",
          unit: m.unit,
          quantity: "1",
          pieces: "",
          // Prefill at exact 2dp: last purchase price if we have one, else the list MRP.
          rate: m.purchasePrice || m.mrp ? String(r2(m.purchasePrice || m.mrp || 0)) : "",
          // Starts from the material's own billing tag; can be changed per line below.
          billingType: m.billingType === "non-billable" ? "non-billable" : "billable",
          remark: "",
        },
      ];
    });
    setSearchInput("");
    setSearchResults([]);
    setJustAdded(m._id);
    setTimeout(() => setJustAdded(null), 1200);
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (searchResults.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((h) => Math.min(h + 1, searchResults.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      addLine(searchResults[highlighted]);
    } else if (e.key === "Escape") {
      setSearchResults([]);
    }
  }

  function updateLine(i: number, patch: Partial<OrderLine>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, j) => j !== i));
  }

  const total = useMemo(
    () => r2(lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0)),
    [lines]
  );

  // The PO's own flag is just a summary: a mixed order stays billable.
  const billingType = lines.length > 0 && lines.every((l) => l.billingType === "non-billable") ? "non-billable" : "billable";
  const billableTotal = r2(
    lines
      .filter((l) => l.billingType !== "non-billable")
      .reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0)
  );
  const nonBillableTotal = r2(total - billableTotal);

  function setAllBilling(value: "billable" | "non-billable") {
    setLines((prev) => prev.map((l) => ({ ...l, billingType: value })));
  }

  const filteredBrowseList = useMemo(
    () => browseList.filter((m) => matchesSearch([m.name, m.productId, m.category, m.size, m.make], browseFilter)),
    [browseList, browseFilter],
  );

  const vendorDone = !!vendorId;
  const materialsDone = lines.length > 0;
  const badQtyRate = lines.some((l) => !(Number(l.quantity) > 0) || !(Number(l.rate) >= 0));

  async function handleSubmit() {
    setTouched(true);
    setError("");
    if (!orderDate) return setError("Please pick a PO date.");
    if (!vendorId) return setError("Please select a vendor.");
    if (lines.length === 0) return setError("Add at least one material.");
    const badPieces = lines.find((l) => parsePieces(l.pieces) === null);
    if (badPieces) return setError(`${badPieces.name}: ${PIECES_ERROR}.`);
    if (badQtyRate) return setError("Every line needs a quantity above zero and a rate.");
    if (!expectedDate) return setError("Please pick an expected delivery date.");
    if (destination === "project" && !projectId) return setError("Please select a project for direct delivery.");

    setSaving(true);
    const payload = {
      vendor: vendorId,
      lines: lines.map((l) => ({ material: l.material, quantity: l.quantity, pieces: l.pieces, rate: l.rate, billingType: l.billingType, remark: l.remark })),
      orderDate,
      expectedDate,
      destination,
      contactPerson,
      contactNumber,
      project: destination === "project" ? projectId : undefined,
      billingType,
      notes,
      freight,
      gstPercent,
      paymentTerms,
    };
    const res = editId
      ? await apiPatch(`/api/primary-orders/${editId}`, payload)
      : await apiPost("/api/primary-orders", payload);
    setSaving(false);

    if (res.success === false) {
      setError(res.error?.message ?? "Could not place the order.");
      return;
    }
    // Order placed — clear any saved draft so it isn't offered again.
    if (!editId) {
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* ignore */
      }
    }
    setBaseline(formSnapshot);
    setDraftRestored(false);
    // Show the order that was just placed.
    router.push(res.data?._id ? `/procurement/${res.data._id}` : "/procurement");
  }

  return (
    <div className="space-y-8 max-w-4xl pb-28">
      <PageHeader
        kicker={editId ? "Procurement · edit order" : "Procurement · new order"}
        title={editId ? "Edit purchase order" : "Place a purchase order"}
        description={editId ? "Change the vendor, materials, dates or destination, then save." : "Pick a vendor, add materials from the catalogue, then choose where the order should land."}
        actions={
          <>
            <Link href="/procurement#purchase-orders">
              <Button variant="secondary">
                <FileStack className="h-4 w-4" /> See all POs
              </Button>
            </Link>
            <Link href="/procurement">
              <Button variant="secondary">
                <ArrowLeft className="h-4 w-4" /> Back
              </Button>
            </Link>
          </>
        }
      />

      {draftRestored && (
        <div className="flex items-center justify-between gap-3 border border-ink-200 bg-paper-100 px-4 py-3 text-[13px] text-ink-700">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 text-pos shrink-0 mt-0.5" />
            <span>
              <span className="font-medium text-ink-900">Draft restored.</span> Your previous order details are back exactly as you left them.
            </span>
          </div>
          <button
            type="button"
            onClick={discardDraft}
            className="shrink-0 text-[12px] font-medium text-ink-600 hover:text-neg"
          >
            Discard draft
          </button>
        </div>
      )}

      {restockCount > 0 && (
        <div className="flex items-start gap-2.5 border border-warn/30 bg-warn/10 px-4 py-3 text-[13px] text-ink-700">
          <AlertTriangle className="h-4 w-4 text-warn shrink-0 mt-0.5" />
          <div>
            <span className="font-medium text-ink-900">{restockCount} material{restockCount === 1 ? "" : "s"} pre-filled</span> from the
            low-stock alert, each at the quantity needed to clear the shortfall. Pick a vendor, check the rates, and place the order.
          </div>
        </div>
      )}

      <VendorModal
        open={vendorModalOpen}
        onClose={() => setVendorModalOpen(false)}
        onCreated={(v) => {
          setVendors((list) => [...list, v].sort((a, b) => a.vendorName.localeCompare(b.vendorName)));
          setVendorId(v._id);
        }}
      />

      {/* ── 1. Vendor ── */}
      <section className="card-pad space-y-4">
        <StepHeader step={1} title="Vendor" description="Select who this order is placed with." done={vendorDone} />
        <div className="relative" ref={vendorBoxRef}>
          <div className="mb-1.5 flex items-center justify-between">
            <div className="label">
              Vendor <span className="text-neg">*</span>
            </div>
            {canAddVendor && (
              <button
                type="button"
                onClick={() => setVendorModalOpen(true)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-600 hover:text-ink-900"
              >
                <Plus className="h-3.5 w-3.5" /> Add new vendor
              </button>
            )}
          </div>
          {vendorsError && <p className="mb-1.5 text-[12.5px] text-neg">Vendors could not be loaded: {vendorsError}</p>}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder={vendor ? vendor.vendorName : "Search vendor name, contact or city…"}
              value={vendorSearch}
              onChange={(e) => handleVendorSearchChange(e.target.value)}
              onKeyDown={handleVendorKeyDown}
              className={clsx("field !pl-8 !pr-8", touched && !vendorId && "!border-neg")}
            />
            {vendorSearch ? (
              <button
                type="button"
                onClick={() => setVendorSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              vendorId && (
                <CheckCircle2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-pos" />
              )
            )}
          </div>
          {touched && !vendorId && <p className="mt-1 text-[12px] text-neg">Choose a vendor to continue</p>}

          {vendorSearch && vendorResults.length > 0 && (
            <div className="absolute z-10 mt-1 w-full max-h-72 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
              {vendorResults.map((v, i) => (
                <button
                  key={v._id}
                  type="button"
                  onClick={() => selectVendor(v)}
                  onMouseEnter={() => setVendorHighlighted(i)}
                  className={clsx(
                    "w-full text-left px-3 py-2 transition-colors",
                    i === vendorHighlighted ? "bg-paper-200/80" : "hover:bg-paper-100"
                  )}
                >
                  <div className="text-[13px] font-medium text-ink-900">{v.vendorName}</div>
                  <div className="text-[11.5px] text-ink-400">
                    {v.contactPerson} · {v.phone}
                    {v.city ? ` · ${v.city}` : ""}
                  </div>
                </button>
              ))}
            </div>
          )}
          {vendorSearch && vendorResults.length === 0 && (
            <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
              No vendors match “{vendorSearch.trim()}”.
            </div>
          )}
        </div>

        {vendor ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 rounded border border-paper-200 bg-paper-100/60 px-4 py-3 text-[13px] animate-[fadeIn_0.15s_ease]">
            <div className="flex items-center gap-2 text-ink-700">
              <Building2 className="h-3.5 w-3.5 text-ink-400 shrink-0" /> {vendor.contactPerson}
            </div>
            <div className="flex items-center gap-2 text-ink-700">
              <Phone className="h-3.5 w-3.5 text-ink-400 shrink-0" /> {vendor.phone}
            </div>
            {vendor.email && (
              <div className="flex items-center gap-2 text-ink-700">
                <Mail className="h-3.5 w-3.5 text-ink-400 shrink-0" /> {vendor.email}
              </div>
            )}
            {(vendor.address || vendor.city) && (
              <div className="flex items-center gap-2 text-ink-700">
                <MapPin className="h-3.5 w-3.5 text-ink-400 shrink-0" />
                {[vendor.address, vendor.city, vendor.state].filter(Boolean).join(", ")}
              </div>
            )}
            {vendor.gst && (
              <div className="flex items-center gap-2 text-ink-700">
                <Hash className="h-3.5 w-3.5 text-ink-400 shrink-0" /> GSTIN {vendor.gst}
              </div>
            )}
          </div>
        ) : (
          <p className="text-[12.5px] text-ink-400">Vendor details — contact, phone, address — will appear here once selected.</p>
        )}
      </section>

      {/* ── 2. Materials ── */}
      <section className="card-pad space-y-4">
        <StepHeader
          step={2}
          title="Materials"
          description="Browse the full catalogue, or search and pick from suggestions."
          done={materialsDone}
          actions={
            <div className="flex items-center gap-2">
              {lines.length > 0 && (
                <span className="text-[12px] font-medium text-ink-500">
                  {lines.length} item{lines.length === 1 ? "" : "s"} added
                </span>
              )}
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setMode("search")}
                  className={clsx(
                    "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
                    mode === "search"
                      ? "bg-ink-900 text-paper-50 border-ink-900"
                      : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
                  )}
                >
                  <Search className="h-3.5 w-3.5" /> Search
                </button>
                <button
                  type="button"
                  onClick={() => setMode("browse")}
                  className={clsx(
                    "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium border transition-colors",
                    mode === "browse"
                      ? "bg-ink-900 text-paper-50 border-ink-900"
                      : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
                  )}
                >
                  <List className="h-3.5 w-3.5" /> Browse all
                </button>
              </div>
            </div>
          }
        />

        {mode === "search" && (
          <div className="relative" ref={searchBoxRef}>
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              placeholder="Search material name, make or size… (↓↑ to navigate, ↵ to add)"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              className="field !pl-8 !pr-8"
              autoFocus
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {searchResults.length > 0 && (
              <div className="absolute z-10 mt-1 w-full max-h-96 overflow-y-auto card divide-y divide-paper-200 shadow-lg">
                {searchResults.map((m, i) => (
                  <button
                    key={m._id}
                    type="button"
                    onClick={() => addLine(m)}
                    onMouseEnter={() => setHighlighted(i)}
                    className={clsx(
                      "w-full text-left px-3 py-2 transition-colors flex items-center justify-between gap-3",
                      i === highlighted ? "bg-paper-200/80" : "hover:bg-paper-100"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-ink-900 truncate">{m.name}</div>
                      <div className="text-[11.5px] text-ink-400">
                        {m.productId} · {m.size || m.make || m.category}
                      </div>
                    </div>
                    <div className="text-right shrink-0 text-[12px]">
                      <div className="tnum text-ink-700">{qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} in stock</div>
                      <div className="tnum text-ink-500">{m.purchasePrice ? inrRate(m.purchasePrice) : m.mrp ? `MRP ${inrRate(m.mrp)}` : "no rate"}</div>
                    </div>
                  </button>
                ))}
                <div className="px-3 py-2 bg-paper-100 text-[12px] text-ink-500 flex items-center justify-between gap-2">
                  <span className="tnum">
                    {searchTotal} match{searchTotal === 1 ? "" : "es"} for “{searchInput.trim()}”
                    {searchTotal > searchResults.length ? ` — showing first ${searchResults.length}` : ""}
                  </span>
                  {searchTotal > searchResults.length && (
                    <button
                      type="button"
                      className="shrink-0 font-medium text-ink-900 underline underline-offset-2 hover:text-ink-600"
                      onClick={() => {
                        setBrowseFilter(searchInput.trim());
                        setMode("browse");
                        setSearchResults([]);
                        setSearchTotal(0);
                      }}
                    >
                      Browse all matches
                    </button>
                  )}
                </div>
              </div>
            )}
            {searchInput.trim() && searchResults.length === 0 && (
              <div className="absolute z-10 mt-1 w-full card px-3 py-3 text-center text-[12.5px] text-ink-400 shadow-lg">
                No materials match “{searchInput.trim()}”.
              </div>
            )}
          </div>
        )}

        {mode === "browse" && (
          <div>
            <div className="relative mb-2">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-400" />
              <input
                type="text"
                placeholder="Filter this list…"
                value={browseFilter}
                onChange={(e) => setBrowseFilter(e.target.value)}
                className="field !pl-8"
              />
            </div>
            {browseFilter.trim() && !browseLoading && (
              <p className="mb-1.5 text-[12px] text-ink-400 tnum">
                {filteredBrowseList.length} material{filteredBrowseList.length === 1 ? "" : "s"} match “{browseFilter.trim()}”
              </p>
            )}
            <div className="max-h-96 overflow-y-auto border border-paper-200 divide-y divide-paper-200">
              {browseLoading ? (
                <div className="p-6 text-center text-[13px] text-ink-400">Loading catalogue…</div>
              ) : filteredBrowseList.length === 0 ? (
                <div className="p-6 text-center text-[13px] text-ink-400">No materials match that filter.</div>
              ) : (
                filteredBrowseList.map((m) => {
                  const added = lines.some((l) => l.material === m._id);
                  return (
                    <button
                      key={m._id}
                      type="button"
                      disabled={added}
                      onClick={() => addLine(m)}
                      className={clsx(
                        "w-full text-left px-3 py-2 flex items-center justify-between gap-3 transition-colors",
                        added ? "bg-pos/5 cursor-default" : "hover:bg-paper-100"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-ink-900 truncate">{m.name}</div>
                        <div className="text-[11.5px] text-ink-400">
                          {m.productId} · {m.size || m.make || m.category} · {m.unit}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className={clsx("tnum text-[12px]", m.available > 0 ? "text-ink-700" : "text-neg")}>
                          {qtyDual(m.available, m.unit, m.name, m.countedUnit, m.countedUnitSize)} in stock
                        </span>
                        {added ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-pos font-medium">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Added
                          </span>
                        ) : (
                          <Plus className="h-4 w-4 text-ink-400" />
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* ── Order lines ── */}
        {lines.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-paper-300 py-10 text-center">
            <PackageSearch className="h-7 w-7 text-ink-300" strokeWidth={1.5} />
            <p className="text-[13px] text-ink-400">No materials added yet.</p>
            <p className="text-[12px] text-ink-400">Search above or browse the catalogue to add items.</p>
          </div>
        ) : (
          <div className="border border-paper-200 overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead>
                <tr>
                  <th className="th">Material</th>
                  <th className="th w-28 text-right">In stock</th>
                  <th className="th w-36">Billing</th>
                  <th className="th w-28 text-right">Qty</th>
                  <th className="th w-28 text-right">Rate ₹</th>
                  <th className="th w-28 text-right">Amount</th>
                  <th className="th w-10" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const lineBad = !(Number(l.quantity) > 0) || !(Number(l.rate) >= 0);
                  return (
                    <tr key={l.material} className={clsx(justAdded === l.material && "bg-pos/5")}>
                      <td className="px-2 py-1.5 text-[13px] text-ink-900">
                        {l.size && !l.name.endsWith(` · ${l.size}`) ? `${l.name} · ${l.size}` : l.name}
                        <input
                          type="text"
                          value={l.remark}
                          onChange={(e) => updateLine(i, { remark: e.target.value })}
                          placeholder="Add a note for this line, e.g. 25 MTR X 22 ROLL"
                          className="mt-1 block w-full border-0 border-b border-dashed border-paper-300 bg-transparent !px-0 py-0.5 text-[12px] italic text-ink-500 placeholder:text-ink-300 focus:border-ink-500 focus:outline-none"
                          aria-label={`Note for ${l.name}`}
                        />
                      </td>
                      <td className={clsx("px-2 py-1.5 text-right tnum text-[13px]", stock[l.material] === 0 ? "text-neg" : "text-ink-700")}>
                        {stock[l.material] === undefined ? "…" : `${stock[l.material].toLocaleString("en-IN")} ${l.unit}`}
                      </td>
                      <td className="px-2 py-1.5">
                        <select
                          className="field !py-1.5 !text-[12px]"
                          value={l.billingType}
                          onChange={(e) => updateLine(i, { billingType: e.target.value as OrderLine["billingType"] })}
                          aria-label={`Billing for ${l.name}`}
                        >
                          <option value="billable">Billable</option>
                          <option value="non-billable">Non-billable</option>
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="relative">
                          <input
                            type="number"
                            min={0}
                            className={clsx("field !py-1.5 !text-[13px] !pr-9 text-right", touched && lineBad && "!border-neg")}
                            value={l.quantity}
                            onChange={(e) => updateLine(i, { quantity: e.target.value })}
                          />
                          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] text-ink-400">
                            {l.unit}
                          </span>
                        </div>
                        {takesPieces(l.unit, l.name) && (
                          <div className="relative mt-1">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              inputMode="numeric"
                              placeholder="0"
                              className={clsx("field !py-1.5 !text-[13px] !pr-9 text-right", parsePieces(l.pieces) === null && "!border-neg")}
                              value={l.pieces}
                              onChange={(e) => updateLine(i, { pieces: e.target.value })}
                              aria-label={`Pieces of ${l.name}`}
                            />
                            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] text-ink-400">pc</span>
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          className={clsx("field !py-1.5 !text-[13px] text-right", touched && lineBad && "!border-neg")}
                          value={l.rate}
                          onChange={(e) => updateLine(i, { rate: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right tnum text-[13px] font-medium">
                        {inrExact((Number(l.quantity) || 0) * (Number(l.rate) || 0))}
                      </td>
                      <td className="px-1 py-1.5 text-center">
                        <button
                          type="button"
                          onClick={() => removeLine(i)}
                          className="p-1.5 text-ink-400 hover:text-neg"
                          aria-label={`Remove ${l.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-paper-200 text-[13px]">
              <button type="button" onClick={() => setLines([])} className="text-[12px] text-ink-400 hover:text-neg">
                Clear all
              </button>
              <div className="text-right">
                <span className="font-semibold text-ink-900 tnum">Total {inrExact(total)}</span>
                {nonBillableTotal > 0 && (
                  <div className="text-[11.5px] text-ink-400 tnum">
                    Billable {inrExact(billableTotal)} · DIPL cost {inrExact(nonBillableTotal)}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ── 3. Delivery ── */}
      <section className="card-pad space-y-4">
        <StepHeader step={3} title="Delivery" description="When it's expected, and where it should land." done={!!expectedDate} />
        <FormInput
          label="PO date"
          required
          type="date"
          value={orderDate}
          onChange={(e) => setOrderDate(e.target.value)}
          error={touched && !orderDate ? "Pick a PO date" : undefined}
          className="max-w-xs"
        />
        <FormInput
          label="Expected delivery date"
          required
          type="date"
          value={expectedDate}
          onChange={(e) => setExpectedDate(e.target.value)}
          error={touched && !expectedDate ? "Pick an expected date" : undefined}
          className="max-w-xs"
        />

        <div>
          <div className="label mb-1.5">Destination</div>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setDestination("inventory")}
              className={clsx(
                "px-3 py-1.5 text-[13px] font-medium border transition-colors",
                destination === "inventory"
                  ? "bg-ink-900 text-paper-50 border-ink-900"
                  : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
              )}
            >
              To DIPL Godown
            </button>
            <button
              type="button"
              onClick={() => setDestination("project")}
              className={clsx(
                "px-3 py-1.5 text-[13px] font-medium border transition-colors",
                destination === "project"
                  ? "bg-ink-900 text-paper-50 border-ink-900"
                  : "border-paper-300 bg-paper-50 text-ink-600 hover:text-ink-900"
              )}
            >
              Direct to project
            </button>
          </div>
          <p className="mt-1.5 text-[12px] text-ink-400">
            {destination === "inventory"
              ? "Stock arrives into the warehouse and can be allocated to any project later."
              : "Stock is booked straight against one project's site."}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 max-w-md">
          <FormInput
            label="Contact person"
            value={contactPerson}
            onChange={(e) => setContactPerson(e.target.value)}
            placeholder="Who will receive this order?"
          />
          <FormInput
            label="Mobile number"
            type="tel"
            value={contactNumber}
            onChange={(e) => setContactNumber(e.target.value)}
            placeholder="Receiving contact's mobile"
          />
        </div>

        {destination === "project" && (
          <>
            <FormSelect
              label="Project"
              required
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              error={touched && !projectId ? "Choose a project" : undefined}
              className="max-w-md"
            >
              <option value="">Select project</option>
              {projects.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </FormSelect>
            <div className="max-w-md space-y-1.5">
              <FormSelect
                label="Billing for all lines"
                value={billingType}
                onChange={(e) => setAllBilling(e.target.value as "billable" | "non-billable")}
              >
                <option value="billable">Billable — customer is charged</option>
                <option value="non-billable">Non-billable — DIPL pays, not charged to customer</option>
              </FormSelect>
              <p className="text-[12px] text-ink-500">
                Each material starts from its own catalogue tag and can be changed line by line in the table
                above. A mixed order keeps its billable lines on the customer&apos;s bill and books the rest as
                DIPL cost.
              </p>
            </div>
          </>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <FormInput label="Freight (₹)" type="number" min="0" value={freight} onChange={(e) => setFreight(e.target.value)} />
          <FormInput label="GST %" type="number" min="0" max="28" value={gstPercent} onChange={(e) => setGstPercent(e.target.value)} />
          <FormInput label="Payment terms" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
        </div>

        <FormTextarea label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </section>

      {/* ── Sticky summary bar ── */}
      <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-paper-300 bg-paper-50/95 backdrop-blur supports-[backdrop-filter]:bg-paper-50/80">
        <div className="max-w-4xl mx-auto px-4 sm:px-0 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-[13px] text-ink-600">
            {lines.length > 0 ? (
              <>
                <span className="font-semibold text-ink-900 tnum">{inrExact(total)}</span>
                <span className="text-ink-400"> · {lines.length} item{lines.length === 1 ? "" : "s"}</span>
                {vendor && <span className="text-ink-400"> · {vendor.vendorName}</span>}
              </>
            ) : (
              <span className="text-ink-400">Add materials to see the order total.</span>
            )}
            {error && <div className="text-neg mt-0.5">{error}</div>}
          </div>
          <div className="flex gap-2">
            <Link href="/procurement">
              <Button variant="secondary">Cancel</Button>
            </Link>
            <Button onClick={handleSubmit} disabled={saving || editLoading}>
              {saving ? (editId ? "Saving…" : "Placing order…") : editLoading ? "Loading…" : editId ? "Save changes" : "Place order"}
            </Button>
          </div>
        </div>
      </div>

      {/* ── Leave-with-unsaved-work prompt: draft it, or discard ── */}
      <Modal
        open={guardOpen}
        onClose={() => { setGuardOpen(false); setPendingHref(null); }}
        title="Leave this order?"
        maxWidth="max-w-md"
      >
        <p className="text-[13.5px] leading-relaxed text-ink-600">
          You have unsaved changes on this purchase order. Save it as a draft to come back to it exactly as it is, or discard the changes.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={() => { setGuardOpen(false); setPendingHref(null); }}>
            Stay on page
          </Button>
          <Button variant="danger" onClick={() => finishGuard(false)}>Discard</Button>
          <Button onClick={() => finishGuard(true)}>Draft the PO</Button>
        </div>
      </Modal>
    </div>
  );
}
