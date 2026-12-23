import { NextRequest } from "next/server";
import { Vendor } from "@/server/models/vendor";
import { handleList, handleCreate } from "@/lib/api-handler";
import { VENDOR_FIELDS } from "@/config/writable-fields";

export async function GET(req: NextRequest) {
  return handleList(req, {
    model: Vendor as never,
    permission: "vendor.view",
    // Whoever raises purchase orders has to be able to pick the vendor, but sees only what the order form shows.
    pickList: {
      permission: "purchase_order.create",
      select: "vendorName contactPerson phone email address city state gst",
    },
    searchFields: ["vendorName", "contactPerson", "phone", "email"],
  });
}

export async function POST(req: NextRequest) {
  return handleCreate(req, {
    model: Vendor as never,
    permission: "vendor.create",
    fields: VENDOR_FIELDS,
    module: "vendors",
  });
}
