import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET(req: NextRequest) {
  const userId = Number(req.nextUrl.searchParams.get("userId"));
  const { data: user } = await supabaseAdmin.from("users").select('role,isCDL').eq("id", userId).single();
  if (user?.role !== "bijnisBuyer" || !user.isCDL) return NextResponse.json({ error: "CDL permission required" }, { status: 403 });
  const mode = req.nextUrl.searchParams.get("mode") ?? "pending";
  let query = supabaseAdmin.from("requirements").select("id,type,status,label_name,category_name,category_id,created_by,cdl_user_id,submitted_at,reviewed_at,expiry_date,cdl_rejection_reason,creator:users!requirements_created_by_fkey(name,darkstore_name)");
  if (mode === "unallocated") query = query.in("type", ["NEW_LABEL", "NEW_VARIETY"]).eq("status", "PENDING_CDL_REVIEW").is("cdl_user_id", null);
  else if (mode === "supply_unassigned") query = query.eq("status", "OPEN").is("assigned_to_user_id", null)
    .or("reviewed_at.not.is.null,and(type.eq.RESTOCK,submitted_at.not.is.null)");
  else if (mode === "reviewed") query = query.eq("cdl_user_id", userId).not("reviewed_at", "is", null);
  else query = query.in("type", ["NEW_LABEL", "NEW_VARIETY"]).eq("cdl_user_id", userId).eq("status", "PENDING_CDL_REVIEW");
  const { data, error } = await query.order("submitted_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data });
}
