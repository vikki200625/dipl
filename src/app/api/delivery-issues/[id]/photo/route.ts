import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/server/db/connection";
import { DeliveryIssue } from "@/server/models/delivery-issue";
import { getAuthenticatedUser } from "@/lib/api-utils";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await connectDB();
  const user = await getAuthenticatedUser();
  if (!user) return new NextResponse("Unauthorized", { status: 401 });
  if (!user.permissions.includes("inventory.view")) return new NextResponse("Forbidden", { status: 403 });
  if (!mongoose.isValidObjectId(id)) return new NextResponse("Not found", { status: 404 });

  const issue = await DeliveryIssue.findById(id).select("photo photoMimeType").lean();
  if (!issue?.photo) return new NextResponse("Not found", { status: 404 });

  return new NextResponse(new Uint8Array(issue.photo as unknown as Buffer), {
    status: 200,
    headers: { "Content-Type": issue.photoMimeType || "image/jpeg", "Cache-Control": "private, max-age=3600" },
  });
}
