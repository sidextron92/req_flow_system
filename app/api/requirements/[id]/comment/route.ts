// POST /api/requirements/[id]/comment
// Appends a comment object to the comment_log JSONB array.
//
// Body: { userId: number, name: string, comment: string, attachments?: string[] }

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { sendPushNotification } from "@/lib/push.service";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: requirementId } = await params;

  let body: { userId: number; name: string; comment: string; attachments?: string[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { userId, name, comment, attachments } = body;
  const { data: context } = await supabaseAdmin.from("requirements")
    .select("created_by,assigned_to_user_id,cdl_user_id,status").eq("id", requirementId).single();
  if (!context) return NextResponse.json({ error: "Requirement not found" }, { status: 404 });
  if (context.status === "PENDING_CDL_REVIEW" && userId !== context.created_by && userId !== context.cdl_user_id) {
    return NextResponse.json({ error: "Only the creator and assigned CDL can discuss a pending review" }, { status: 403 });
  }
  const hasText        = !!comment?.trim();
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;

  if (!userId || !name || (!hasText && !hasAttachments)) {
    return NextResponse.json(
      { error: "userId, name, and either comment or attachments are required" },
      { status: 400 }
    );
  }

  const newEntry: Record<string, unknown> = {
    userId,
    name,
    comment: comment?.trim() ?? "",
    date: new Date().toISOString(),
  };
  if (hasAttachments) newEntry.attachments = attachments;

  // Atomically append using Postgres jsonb concatenation
  const { error } = await supabaseAdmin.rpc("append_comment", {
    req_id: requirementId,
    new_comment: newEntry,
  });

  if (error) {
    // Fallback: read-modify-write if the RPC doesn't exist yet
    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from("requirements")
      .select("comment_log")
      .eq("id", requirementId)
      .single();

    if (fetchErr) {
      return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    }

    const updatedLog = [...(existing.comment_log ?? []), newEntry];

    const { error: updateErr } = await supabaseAdmin
      .from("requirements")
      .update({ comment_log: updatedLog })
      .eq("id", requirementId);

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 });
    }
  }

  // Fire-and-forget push notification to the other party
  (async () => {
    const { data: requirement } = await supabaseAdmin
      .from("requirements")
      .select("created_by, assigned_to_user_id, cdl_user_id, status, label_name, category_name")
      .eq("id", requirementId)
      .single();

    if (!requirement) return;
    const counterpart = requirement.status === "PENDING_CDL_REVIEW" ? requirement.cdl_user_id : requirement.assigned_to_user_id;
    if (!counterpart) return;

    const recipientId =
      requirement.created_by === userId
        ? counterpart
        : requirement.created_by;

    if (!recipientId || recipientId === userId) return;

    const label      = requirement.label_name || requirement.category_name || "Requirement";
    const notifBody  = hasText
      ? `${name}: ${comment!.trim()}`
      : `${name} sent ${attachments!.length} attachment${attachments!.length > 1 ? "s" : ""}`;

    await sendPushNotification(recipientId, {
      title: `Msg received - ${label} requirement`,
      body: notifBody,
      url: `/requirements/${requirementId}?userId=${recipientId}`,
    });
  })();

  return NextResponse.json({ data: newEntry }, { status: 201 });
}
