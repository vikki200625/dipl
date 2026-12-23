import { NextRequest } from "next/server";
import { Customer } from "@/server/models/customer";
import { handleGet, handleUpdate } from "@/lib/api-handler";
import { CUSTOMER_FIELDS } from "@/config/writable-fields";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGet(id, { model: Customer as never, permission: "customer.view" });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdate(id, req, {
    model: Customer as never,
    permission: "customer.edit",
    fields: CUSTOMER_FIELDS,
    module: "customers",
  });
}
