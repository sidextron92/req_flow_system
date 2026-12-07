// POST /api/transcribe
// Accepts a voice note file as multipart/form-data, returns transcript string.

import { NextRequest, NextResponse } from "next/server";
import { transcribeAudio, TranscriptionError } from "@/lib/transcribe";

export async function POST(req: NextRequest) {
  try {
    let formData: FormData;
    try { formData = await req.formData(); }
    catch { return NextResponse.json({ error: "Invalid audio upload" }, { status: 400 }); }
    const file = formData.get("audio");
    if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "No audio file provided" }, { status: 400 });
    if (file.size > 10 * 1024 * 1024) return NextResponse.json({ error: "Recording exceeds 10 MB. Please record a shorter voice note." }, { status: 413 });
    const buffer = Buffer.from(await file.arrayBuffer());
    const transcript = await transcribeAudio(buffer, file.type);
    return NextResponse.json({ transcript });
  } catch (err) {
    if (err instanceof TranscriptionError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("Transcription request failed", err);
    return NextResponse.json({ error: "Could not transcribe the recording. Please retry." }, { status: 502 });
  }
}
