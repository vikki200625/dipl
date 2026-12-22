import mongoose, { type PipelineStage } from "mongoose";
import { StockTransaction } from "@/server/models/stock-transaction";
import { ProjectSiteLog } from "@/server/models/project-site-log";

/**
 * The Stock ledger used to be only the old Product-based StockTransaction
 * collection. Both flows now share one pipeline: old ledger rows and the
 * project-site movements (dispatch / consumed / returned) are normalised into
 * the same shape so the table, the type counts and the item dropdown can never
 * disagree.
 */
export interface LedgerFilters {
  type?: string;
  project?: string;
  warehouse?: string;
  item?: string;
  product?: string;
}

export interface LedgerRow {
  _id: mongoose.Types.ObjectId;
  source: "ledger" | "site";
  type: string;
  billingType?: "billable" | "non-billable";
  issueSource?: "vendor" | "inventory";
  quantity: number;
  previousQuantity?: number;
  newQuantity?: number;
  createdAt: Date;
  notes?: string;
  inTransit?: boolean;
  sku?: string;
  itemName?: string;
  itemSize?: string;
  vendorName?: string;
  invoiceId?: string;
  invoiceNo?: string;
  /** Who received the goods, as recorded on the supplier bill. */
  receivedBy?: string;
  challanId?: string;
  challanNo?: string;
  transferId?: string;
  transferNo?: string;
  fromProjectName?: string;
  unit?: string;
  rate: number;
  value: number;
  /** Exact rate / value as stored decimal text; absent on rows saved before exact values existed. */
  rateExact?: string;
  valueExact?: string;
  /** Exact FIFO slices behind a site movement (qty × actual lot rate) — empty for plain ledger rows. */
  priceBands?: { rate: number; quantity: number; value: number; rateExact?: string; valueExact?: string }[];
  warehouse?: { name?: string } | null;
  project?: { projectId?: string; name?: string } | null;
  createdBy?: { name?: string } | null;
}

const objectId = (v?: string) =>
  v && mongoose.isValidObjectId(v) ? new mongoose.Types.ObjectId(v) : undefined;

function filterMatch(filters: LedgerFilters): Record<string, unknown> {
  const match: Record<string, unknown> = {};
  if (filters.type) match.type = filters.type;
  const project = objectId(filters.project);
  if (project) match.project = project;
  const warehouse = objectId(filters.warehouse);
  if (warehouse) match.warehouse = warehouse;
  // Items are identified by SKU / productId string, because the same physical
  // item can exist in both catalogues with different ObjectIds.
  if (filters.item) match.sku = filters.item;
  const product = objectId(filters.product);
  if (product) match.$or = [{ product }, { material: product }];
  return match;
}

/** Union + catalogue lookups + unified item key, shared by every ledger query. */
export function ledgerBasePipeline(filters: LedgerFilters): PipelineStage[] {
  const match = filterMatch(filters);
  return [
    {
      $project: {
        _id: 1,
        source: { $literal: "ledger" },
        type: 1,
        quantity: 1,
        previousQuantity: 1,
        newQuantity: 1,
        product: "$product",
        material: { $literal: null },
        warehouse: "$warehouse",
        project: "$project",
        createdAt: "$createdAt",
        createdBy: "$createdBy",
        notes: "$notes",
        rate: "$rate",
        value: "$value",
        inTransit: { $literal: false },
        billingType: { $literal: "billable" },
        issueSource: { $literal: null },
        vendorId: { $literal: null },
        referenceNo: { $literal: null },
        stockTransferNo: { $literal: null },
        deliveryReceipt: { $literal: null },
        priceBands: { $literal: [] },
        dispatchDay: { $literal: null },
        referenceType: "$referenceType",
        referenceId: "$referenceId",
      },
    },
    {
      $unionWith: {
        coll: ProjectSiteLog.collection.name,
        pipeline: [
          // A requested requirement has not moved any stock yet.
          { $match: { deliveryStatus: { $ne: "requested" } } },
          {
            $project: {
              _id: 1,
              source: { $literal: "site" },
              type: {
                $switch: {
                  branches: [
                    { case: { $eq: ["$type", "dispatch"] }, then: "site_issue" },
                    { case: { $eq: ["$type", "returned"] }, then: "site_return" },
                  ],
                  default: "$type",
                },
              },
              quantity: 1,
              previousQuantity: { $literal: null },
              newQuantity: { $literal: null },
              product: { $literal: null },
              material: "$material",
              warehouse: { $literal: null },
              project: "$project",
              createdAt: "$createdAt",
              createdBy: "$createdBy",
              notes: "$note",
              rate: "$rate",
              rateExact: "$rateExact",
              valueExact: "$valueExact",
              value: { $ifNull: ["$value", { $multiply: ["$quantity", { $ifNull: ["$rate", 0] }] }] },
              inTransit: { $eq: ["$deliveryStatus", "in_transit"] },
              billingType: {
                $cond: [
                  { $eq: ["$billingType", "non-billable"] },
                  "non-billable",
                  { $cond: [{ $eq: ["$complimentary", true] }, "non-billable", "billable"] },
                ],
              },
              issueSource: "$source",
              vendorId: "$vendor",
              referenceNo: "$referenceNo",
              stockTransferNo: "$stockTransferNo",
              deliveryReceipt: "$deliveryReceipt",
              priceBands: "$priceBands",
              dispatchDay: { $dateToString: { format: "%Y-%m-%d", date: "$date" } },
              referenceType: { $literal: null },
              referenceId: { $literal: null },
            },
          },
        ],
      },
    },
    { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "p" } },
    { $lookup: { from: "materials", localField: "material", foreignField: "_id", as: "m" } },
    {
      $addFields: {
        sku: { $ifNull: [{ $arrayElemAt: ["$p.sku", 0] }, { $arrayElemAt: ["$m.productId", 0] }] },
        itemName: { $ifNull: [{ $arrayElemAt: ["$p.name", 0] }, { $arrayElemAt: ["$m.name", 0] }] },
        itemSize: { $ifNull: [{ $arrayElemAt: ["$p.size", 0] }, { $arrayElemAt: ["$m.size", 0] }] },
        unit: { $ifNull: [{ $arrayElemAt: ["$p.unit", 0] }, { $arrayElemAt: ["$m.unit", 0] }] },
        catalogPrice: { $ifNull: [{ $arrayElemAt: ["$p.purchasePrice", 0] }, 0] },
      },
    },
    // Provenance for the From/Reference columns: vendor, invoice (via the
    // delivery receipt or the movement's own invoice reference), the generated
    // challan for the day, the stock transfer, and the warehouse the lot came from.
    { $lookup: { from: "vendors", localField: "vendorId", foreignField: "_id", as: "ven" } },
    { $lookup: { from: "deliveryreceipts", localField: "deliveryReceipt", foreignField: "_id", as: "rc" } },
    { $lookup: { from: "vendorinvoices", localField: "rc.invoices", foreignField: "_id", as: "rcInv" } },
    { $lookup: { from: "vendorinvoices", localField: "referenceId", foreignField: "_id", as: "refInv" } },
    {
      $lookup: {
        from: "challans",
        let: { p: "$project", d: "$dispatchDay" },
        pipeline: [
          { $match: { $expr: { $and: [{ $eq: ["$project", "$$p"] }, { $eq: ["$dispatchDate", "$$d"] }] } } },
          { $limit: 1 },
        ],
        as: "genCh",
      },
    },
    { $lookup: { from: "stocktransfers", localField: "stockTransferNo", foreignField: "transferNo", as: "st" } },
    { $lookup: { from: "stocklots", localField: "priceBands.lot", foreignField: "_id", as: "lots" } },
    { $lookup: { from: "projects", localField: "st.fromProject", foreignField: "_id", as: "fromProj" } },
    {
      $addFields: {
        vendorName: { $arrayElemAt: ["$ven.vendorName", 0] },
        invoiceId: {
          $cond: [{ $eq: ["$referenceType", "VendorInvoice"] }, "$referenceId", { $arrayElemAt: ["$rcInv._id", 0] }],
        },
        invoiceNo: {
          $cond: [
            { $eq: ["$referenceType", "VendorInvoice"] },
            { $arrayElemAt: ["$refInv.invoiceNo", 0] },
            { $arrayElemAt: ["$rcInv.invoiceNo", 0] },
          ],
        },
        receivedBy: {
          $cond: [
            { $eq: ["$referenceType", "VendorInvoice"] },
            { $arrayElemAt: ["$refInv.receivedBy", 0] },
            { $arrayElemAt: ["$rcInv.receivedBy", 0] },
          ],
        },
        challanId: { $arrayElemAt: ["$genCh._id", 0] },
        challanNo: { $arrayElemAt: ["$genCh.challanNo", 0] },
        transferId: { $arrayElemAt: ["$st._id", 0] },
        transferNo: { $ifNull: [{ $arrayElemAt: ["$st.transferNo", 0] }, "$stockTransferNo"] },
        fromProjectName: { $arrayElemAt: ["$fromProj.name", 0] },
        warehouseId: { $ifNull: ["$warehouse", { $arrayElemAt: ["$lots.warehouse", 0] }] },
      },
    },
    // Old rows without a snapshot fall back to the catalogue price; new rows
    // keep the rate stored on the movement. Rows with exact text (rateExact / valueExact) show
    // that text as it is; the rounded numbers below only serve rows saved before exact values.
    { $addFields: { displayRate: { $round: [{ $ifNull: ["$rate", "$catalogPrice"] }, 4] } } },
    {
      $addFields: {
        displayValue: { $round: [{ $ifNull: ["$value", { $multiply: ["$quantity", "$displayRate"] }] }, 2] },
      },
    },
    ...(Object.keys(match).length ? [{ $match: match } as PipelineStage] : []),
  ];
}

export function ledgerPagePipeline(filters: LedgerFilters, skip: number, limit: number): PipelineStage[] {
  return [
    ...ledgerBasePipeline(filters),
    {
      $facet: {
        data: [
          { $sort: { createdAt: -1, _id: -1 } },
          { $skip: skip },
          { $limit: limit },
          { $lookup: { from: "warehouses", localField: "warehouseId", foreignField: "_id", as: "wh" } },
          { $lookup: { from: "projects", localField: "project", foreignField: "_id", as: "pr" } },
          { $lookup: { from: "users", localField: "createdBy", foreignField: "_id", as: "usr" } },
          {
            $project: {
              _id: 1,
              source: 1,
              type: 1,
              quantity: 1,
              previousQuantity: 1,
              newQuantity: 1,
              createdAt: 1,
              notes: 1,
              inTransit: 1,
              billingType: 1,
              issueSource: 1,
              sku: 1,
              itemName: 1,
              itemSize: 1,
              vendorName: 1,
              invoiceId: 1,
              invoiceNo: 1,
              receivedBy: 1,
              challanId: 1,
              challanNo: 1,
              transferId: 1,
              transferNo: 1,
              fromProjectName: 1,
              unit: 1,
              rate: "$displayRate",
              value: "$displayValue",
              rateExact: 1,
              valueExact: 1,
              priceBands: { $ifNull: ["$priceBands", []] },
              warehouse: { $arrayElemAt: ["$wh", 0] },
              project: { $arrayElemAt: ["$pr", 0] },
              createdBy: { $arrayElemAt: ["$usr", 0] },
            },
          },
        ],
        total: [{ $count: "count" }],
      },
    },
  ];
}

export function ledgerSummaryPipeline(
  filters: LedgerFilters,
  today: Date,
  weekAgo: Date
): PipelineStage[] {
  return [
    ...ledgerBasePipeline(filters),
    {
      $facet: {
        total: [{ $count: "count" }],
        postedToday: [{ $match: { createdAt: { $gte: today } } }, { $count: "count" }],
        lastWeek: [{ $match: { createdAt: { $gte: weekAgo } } }, { $count: "count" }],
        byType: [{ $group: { _id: "$type", count: { $sum: 1 } } }],
      },
    },
  ];
}

export interface LedgerItem {
  code: string;
  name: string;
  count: number;
}

export function ledgerItemsPipeline(filters: LedgerFilters): PipelineStage[] {
  return [
    ...ledgerBasePipeline(filters),
    { $match: { sku: { $nin: [null, ""] } } },
    {
      $group: {
        _id: "$sku",
        name: { $first: "$itemName" },
        count: { $sum: 1 },
      },
    },
    { $project: { _id: 0, code: "$_id", name: 1, count: 1 } },
    { $sort: { name: 1, code: 1 } },
  ];
}

export function runLedgerPage(filters: LedgerFilters, skip: number, limit: number) {
  return StockTransaction.aggregate<{
    data: LedgerRow[];
    total: { count: number }[];
  }>(ledgerPagePipeline(filters, skip, limit));
}
