import { after, NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { cdlAction, getCDLReviewCategories, notifyCDLAction } from "@/lib/cdl";
import { BulkReviewError, parseBulkReviewRequest, processBulkReview } from "@/lib/cdl-bulk";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    let body: unknown;
    try { body = await req.json(); }
    catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
    const request = parseBulkReviewRequest(body);
    const { response, notifications } = await processBulkReview(request, {
      getReviewer: cdlId => supabaseAdmin.from("users").select("role,isCDL").eq("id", cdlId).maybeSingle(),
      getRequirements: ids => supabaseAdmin.from("requirements")
        .select("id,type,cdl_user_id,status,created_by,category_name,updated_at").in("id", ids),
      getCategories: getCDLReviewCategories,
      review: cdlAction,
    });
    // Run the same notifications as single review after responding, with Next's
    // lifecycle support so serverless execution doesn't drop pending push work.
    if (notifications.length) after(async () => {
      await Promise.all(notifications.map(result => notifyCDLAction(result, request.action)));
    });
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof BulkReviewError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Bulk CDL review failed", error);
    return NextResponse.json({ error: "Unable to process the bulk review request" }, { status: 500 });
  }
}
