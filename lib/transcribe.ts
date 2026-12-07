// ============================================================

export class TranscriptionError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = "TranscriptionError"; this.status = status; }
}

export function detectAudioMime(buffer: Buffer, declaredType: string): string {
  if (buffer.length < 128) throw new TranscriptionError("The recording is empty or incomplete. Please record again.", 422);
  // Inspect the actual container, rather than trusting the browser's MIME label.
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (buffer.readUInt32BE(0) === 0x1a45dfa3) return "audio/webm";
  if (buffer.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  if (buffer.toString("ascii", 4, 8) === "ftyp") return "audio/mp4";
  if (buffer.toString("ascii", 0, 3) === "ID3" || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
    return declaredType.split(";")[0] === "audio/aac" ? "audio/aac" : "audio/mpeg";
  }
  throw new TranscriptionError("The recording format could not be read. Please record a new voice note.", 422);
}
// Deepgram transcription service
// Accepts a Buffer of audio data + MIME type, returns transcript.
// Uses Deepgram Nova-3 model with smart_format for best quality.
// ============================================================

export async function transcribeAudio(
  audioBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    throw new TranscriptionError("Voice transcription is not configured. Please contact your administrator.", 503);
  }
  const contentType = detectAudioMime(audioBuffer, mimeType);

  const response = await fetch(
    "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&language=hi",
    {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": contentType,
      },
      body: new Uint8Array(audioBuffer),
    }
  );

  if (!response.ok) {
    const errText = await response.text();
    console.error("Deepgram transcription failed", { status: response.status, mimeType: contentType, bytes: audioBuffer.length, details: errText });
    if (response.status === 400 || response.status === 415 || response.status === 422) {
      throw new TranscriptionError("The audio could not be processed. Please record again, speak for at least one second, and wait before stopping.", 422);
    }
    throw new TranscriptionError("Voice transcription is temporarily unavailable. Please retry shortly.", 502);
  }

  const json = await response.json();
  const transcript: string =
    json?.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";

  return transcript.trim();
}
