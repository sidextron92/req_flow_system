// GET /api/requirements/assigned?userId=X
// Returns supply assignments and, for eligible CDLs, pending review assignments,
// excluding DRAFT status only (COMPLETED is included for "Req for me" closed filter).
// Includes creator info (name, darkstore_name) via users FK join.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET(req: NextRequest) {
  const userId = Number(req.nextUrl.searchParams.get("userId"));
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: "Valid userId is required" }, { status: 400 });
  }

  const { data: user, error: userError } = await supabaseAdmin.from("users")
    .select("role,isCDL").eq("id", userId).single();
  if (userError) return NextResponse.json({ error: userError.message }, { status: userError.code === "PGRST116" ? 404 : 500 });

  let query = supabaseAdmin
    .from("requirements")
    .select(`
      id, type, status, label_name, label_id, is_generic,
      category_id, category_name, expiry_date,
      notes, remarks, qty_required, expected_price, attachments, comment_log, created_at, updated_at,
      assigned_to_user_id, assigned_date, created_by, products_suggested_count, parent_requirement_id,
      requirement_products ( id, product_id, product_name, notes ),
      creator:users!requirements_created_by_fkey ( name, darkstore_name )
    `);
  query = user.role === "bijnisBuyer" && user.isCDL
    ? query.or(`assigned_to_user_id.eq.${userId},and(cdl_user_id.eq.${userId},status.eq.PENDING_CDL_REVIEW,type.in.(NEW_LABEL,NEW_VARIETY))`)
    : query.eq("assigned_to_user_id", userId);
  const { data, error } = await query
    .neq("status", "DRAFT")
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  type CreatorShape = { name: string; darkstore_name: string | null } | null;

  // Flatten the nested `creator` object into top-level fields
  const flattened = (data ?? []).map((row) => {
    // Supabase infers creator as an array type for FK joins; cast through unknown first
    const creator = (row.creator as unknown) as CreatorShape;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { creator: _, ...rest } = row as typeof row & { creator: unknown };
    return {
      ...rest,
      created_by_name:      creator?.name ?? null,
      created_by_darkstore: creator?.darkstore_name ?? null,
    };
  });

  return NextResponse.json({ data: flattened });
}
