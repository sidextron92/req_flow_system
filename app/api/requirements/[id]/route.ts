import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { cdlAction, notifyCDLAction } from "@/lib/cdl";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data, error }, logs, mapped] = await Promise.all([
    supabaseAdmin.from("requirements").select("*, requirement_products(id, product_id, product_name, notes)").eq("id", id).single(),
    supabaseAdmin.from("status_update_log").select("id, change_type, old_value, new_value, changed_by, changed_at").eq("requirement_id", id).order("changed_at"),
    supabaseAdmin.from("mapped_products").select("*").eq("requirementid", id).order("updatedat", { ascending: false }),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: error.code === "PGRST116" ? 404 : 500 });
  if (logs.error) console.error("Failed to fetch requirement history", logs.error.message);
  if (mapped.error) console.error("Failed to fetch mapped products", mapped.error.message);
  const ids = new Set<number>();
  if (data.cdl_user_id) ids.add(Number(data.cdl_user_id));
  for (const row of logs.data ?? []) {
    if (row.changed_by) ids.add(Number(row.changed_by));
    if (row.change_type === "ASSIGNMENT_CHANGE" && Number(row.new_value)) ids.add(Number(row.new_value));
  }
  const users = ids.size ? await supabaseAdmin.from("users").select("id,name").in("id", [...ids]) : { data: [] };
  const names = new Map((users.data ?? []).map(u => [Number(u.id), u.name]));
  const status_updates = (logs.data ?? []).map(row => {
    const name = row.changed_by ? names.get(Number(row.changed_by)) ?? `User ${row.changed_by}` : "System";
    const message = row.change_type === "STATUS_CHANGE"
      ? `${name} changed status: ${row.old_value ?? "—"} → ${row.new_value}`
      : row.change_type === "ASSIGNMENT_CHANGE"
        ? `${name} assigned this to ${names.get(Number(row.new_value)) ?? row.new_value}`
        : `${name} updated: ${row.old_value ?? "—"} → ${row.new_value}`;
    return { id: row.id, change_type: row.change_type, message, changed_at: row.changed_at };
  });
  return NextResponse.json({ data: { ...data, cdl_name: names.get(Number(data.cdl_user_id)) ?? null, mapped_products: mapped.data ?? [] }, status_updates });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const body = await req.json();
    const userId = Number(body.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return NextResponse.json({ error: "Valid userId is required" }, { status: 400 });
    const { data, error } = await cdlAction(id, userId, "SUBMIT", body);
    if (error) {
      console.error("Requirement submission failed", { requirementId: id, code: error.code, message: error.message, details: error.details, hint: error.hint });
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    void notifyCDLAction(data, "SUBMIT");
    return NextResponse.json({ data });
  } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }
}
