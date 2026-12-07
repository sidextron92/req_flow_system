import { NextRequest, NextResponse } from "next/server";
import { cdlAction, notifyCDLAction } from "@/lib/cdl";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const body = await req.json();
    const userId = Number(body.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return NextResponse.json({ error: "Valid userId is required" }, { status: 400 });
    const { data, error } = await cdlAction(id, userId, "REOPEN", { expiry_date: body.newExpiryDate });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    void notifyCDLAction(data, "REOPEN");
    return NextResponse.json({ data: { newRequirementId: data.id } });
  } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }
}
