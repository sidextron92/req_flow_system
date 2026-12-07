import { NextRequest, NextResponse } from "next/server";
import { cdlAction, getCDLReviewCategories, notifyCDLAction } from "@/lib/cdl";
import { supabaseAdmin } from "@/lib/supabase";
import { todayInIndia } from "@/lib/date";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const userId = Number(req.nextUrl.searchParams.get("userId"));
  if (!Number.isSafeInteger(userId) || userId <= 0) return NextResponse.json({ error: "Valid userId is required" }, { status: 400 });
  try {
    const [{ data: user, error: userError }, { data: requirement, error: requirementError }] = await Promise.all([
      supabaseAdmin.from("users").select("role,isCDL").eq("id", userId).single(),
      supabaseAdmin.from("requirements").select("type,status,cdl_user_id,category_id,created_by").eq("id", id).single(),
    ]);
    if (userError) return NextResponse.json({ error: userError.message }, { status: userError.code === "PGRST116" ? 404 : 500 });
    if (!requirement) return NextResponse.json({ error: requirementError?.message ?? "Requirement not found" }, { status: requirementError?.code === "PGRST116" ? 404 : 500 });
    const requiresReview = ["NEW_LABEL", "NEW_VARIETY"].includes(requirement.type);
    const resolved = requiresReview && requirement.cdl_user_id == null ? await supabaseAdmin.rpc("resolve_cdl", {
      p_category: requirement.category_id, p_creator: requirement.created_by,
    }) : { data: requirement.cdl_user_id, error: null };
    if (resolved.error) throw new Error(resolved.error.message);
    const canReview = requiresReview && user?.role === "bijnisBuyer" && user.isCDL === true && requirement.status === "PENDING_CDL_REVIEW" && Number(resolved.data) === userId;
    const categories = canReview ? await getCDLReviewCategories(userId, requirement.created_by) : [];
    return NextResponse.json({ canReview, categories });
  } catch (error) {
    console.error("Failed to load CDL category scope", error);
    return NextResponse.json({ error: "Unable to load categories for this CDL" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const body = await req.json();
    const userId = Number(body.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !["APPROVE", "REJECT"].includes(body.action)) {
      return NextResponse.json({ error: "Valid userId and review action are required" }, { status: 400 });
    }
    const { data: requirement, error: requirementError } = await supabaseAdmin.from("requirements")
      .select("type,created_by,category_name").eq("id", id).single();
    if (requirementError) return NextResponse.json({ error: requirementError.message }, { status: requirementError.code === "PGRST116" ? 404 : 500 });
    if (requirement.type === "RESTOCK") return NextResponse.json({ error: "Restock requirements do not require CDL review" }, { status: 403 });
    if (body.action === "APPROVE") {
      const fields = body.fields ?? {};
      let allowedCategories;
      try { allowedCategories = await getCDLReviewCategories(userId, requirement.created_by); }
      catch (error) {
        console.error("Failed to validate CDL category scope", error);
        return NextResponse.json({ error: "Unable to validate the selected category. Please retry." }, { status: 500 });
      }
      const categoryName = fields.category_name ?? requirement.category_name;
      if (typeof categoryName !== "string" || !allowedCategories.some(category => category.name.toLowerCase() === categoryName.toLowerCase())) {
        return NextResponse.json({ error: "Select a category within your assigned supercategories for this warehouse" }, { status: 403 });
      }
      if (fields.expiry_date !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(fields.expiry_date) || fields.expiry_date < todayInIndia())) {
        return NextResponse.json({ error: "Expiry date must be today or later" }, { status: 400 });
      }
      const attachments = fields.new_attachments ?? [];
      if (!Array.isArray(attachments) || attachments.length > 3) return NextResponse.json({ error: "At most 3 new attachments can be added per review" }, { status: 400 });
      for (const attachment of attachments) {
        if (!attachment || typeof attachment.url !== "string" || typeof attachment.file_name !== "string" || !attachment.file_name.trim()
          || typeof attachment.storage_path !== "string" || !attachment.storage_path.startsWith(`reqflow_attachments:${userId}/`)) {
          return NextResponse.json({ error: "Invalid review attachment" }, { status: 400 });
        }
        const storagePath = attachment.storage_path.slice("reqflow_attachments:".length);
        const expected = new URL(`/storage/v1/object/public/reqflow_attachments/${storagePath}`, process.env.NEXT_PUBLIC_SUPABASE_URL);
        const actual = new URL(attachment.url);
        if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.search || actual.hash) {
          return NextResponse.json({ error: "Attachments must be uploaded through this application" }, { status: 400 });
        }
      }
    }
    const { data, error } = await cdlAction(id, userId, body.action, body.fields ?? {}, body.updatedAt);
    if (error) return NextResponse.json({ error: error.message }, { status: /changed|no longer/.test(error.message) ? 409 : 400 });
    void notifyCDLAction(data, body.action);
    return NextResponse.json({ data });
  } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }
}
