import { connectDB } from "@/server/db/connection";
import { getAuthenticatedUser, errorResponse } from "@/lib/api-utils";
import { buildInventoryExport } from "@/server/services/inventory-export";

export const runtime = "nodejs";

/** DIPL Godown materials workbook: Summary sheet first, then one sheet per category. */
export async function GET() {
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return errorResponse("Unauthorized", "UNAUTHORIZED", 401);
  if (!user.permissions.includes("inventory.view")) return errorResponse("Forbidden", "FORBIDDEN", 403);

  const { buffer, fileName } = await buildInventoryExport();
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
