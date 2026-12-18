import { NextRequest, NextResponse } from "next/server";

// Browser transport errors do not appear in function logs unless the browser
// reports them separately. Accept metadata only; never log the original form.
export async function POST(req: NextRequest) {
  const text = await req.text();
  if (text.length > 4096) return new NextResponse(null, { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return new NextResponse(null, { status: 400 }); }
  if (!body || typeof body.requestId !== "string" || !/^[\w-]{1,100}$/.test(body.requestId)) {
    return new NextResponse(null, { status: 400 });
  }
  const diagnostic: Record<string, unknown> = { requestId: body.requestId };
  for (const key of ["stage", "userId", "errorName", "errorMessage", "vercelId", "responseType"]) {
    if (typeof body[key] === "string") diagnostic[key] = body[key].slice(0, 300);
  }
  for (const key of ["status", "estimatedPayloadBytes", "fileCount", "textLength", "durationMs"]) {
    if (typeof body[key] === "number" && Number.isFinite(body[key])) diagnostic[key] = body[key];
  }
  for (const key of ["online", "serviceWorkerControlled"]) {
    if (typeof body[key] === "boolean") diagnostic[key] = body[key];
  }
  diagnostic.userAgent = req.headers.get("user-agent")?.slice(0, 300);
  console.error("[requirements:client-upload]", JSON.stringify(diagnostic));
  return new NextResponse(null, { status: 204 });
}
