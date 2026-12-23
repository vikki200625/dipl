import { NextRequest } from "next/server";
import { Task } from "@/server/models/task";
import { handleGet, handleUpdate } from "@/lib/api-handler";
import { TASK_FIELDS } from "@/config/writable-fields";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGet(id, {
    model: Task as never,
    permission: "task.view",
    populate: ["assignedTo", "project", "site"],
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdate(id, req, {
    model: Task as never,
    permission: "task.edit",
    fields: TASK_FIELDS,
    module: "tasks",
    guard: (user, body, previous) =>
      "assignedTo" in body &&
      String(body.assignedTo ?? "") !== String(previous.assignedTo ?? "") &&
      !user.permissions.includes("task.assign")
        ? "You can't assign tasks"
        : null,
  });
}
