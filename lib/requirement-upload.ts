// Keep transport failures distinct from HTTP/API failures. A rejected fetch has
// no HTTP status and may never reach the Next.js function.
export const MAX_CREATION_BYTES = 4_000_000; // Headroom below Vercel's 4.5 MB request limit.

interface CreationResponse {
  error?: string;
  data?: { id?: string; storage_paths?: string[] };
}

export class RequirementUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequirementUploadError";
  }
}

export async function createRequirement(
  formData: FormData,
  requestId: string,
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; storage_paths: string[] }> {
  let stage = "prepare";
  let status: number | null = null;
  let vercelId: string | null = null;
  let responseType: string | null = null;
  const startedAt = Date.now();
  let payloadBytes = 0;
  let fileCount = 0;
  let textLength = 0;
  try {
    for (const [key, value] of formData.entries()) {
      // Include a conservative multipart allowance per field, including filenames.
      payloadBytes += 1024 + new TextEncoder().encode(key).byteLength;
      if (typeof value === "string") {
        payloadBytes += new TextEncoder().encode(value.replace(/\r\n|\r|\n/g, "\r\n")).byteLength;
        if (key === "notes" || key === "remarks") textLength += value.length;
      } else {
        payloadBytes += value.size + new TextEncoder().encode(value.name).byteLength;
        fileCount++;
      }
    }
    if (payloadBytes > MAX_CREATION_BYTES) {
      throw new RequirementUploadError("The combined images, audio and text are too large. Please remove some attachments and try again.");
    }

    stage = "send";
    const response = await fetcher("/api/requirements", {
      method: "POST",
      headers: { "X-ReqFlow-Request-ID": requestId },
      body: formData,
    });
    status = response.status;
    vercelId = response.headers?.get("x-vercel-id") ?? null;
    responseType = response.headers?.get("content-type") ?? null;
    stage = "read_response";
    const text = await response.text();
    let json: CreationResponse = {};
    try { json = JSON.parse(text); } catch { /* Platform errors may be HTML/plain text. */ }
    stage = "validate_response";
    if (!response.ok) {
      throw new RequirementUploadError(
        response.status === 413
          ? "The upload exceeds the server size limit. Please remove some attachments and try again."
          : typeof json?.error === "string" ? json.error : `Upload failed (${response.status}). Please try again.`
      );
    }
    if (typeof json?.data?.id !== "string" || !json.data.id) {
      throw new RequirementUploadError("The server returned an invalid upload response. Please try again.");
    }
    return { id: json.data.id, storage_paths: json.data.storage_paths ?? [] };
  } catch (error) {
    const online = typeof navigator === "undefined" ? null : navigator.onLine;
    const diagnostic = {
      requestId, stage, status, vercelId, responseType, estimatedPayloadBytes: payloadBytes, fileCount, textLength,
      userId: String(formData.get("userId") ?? ""),
      durationMs: Date.now() - startedAt,
      online,
      errorName: error instanceof Error ? error.name : "UnknownError",
      // Do not send user-entered text, filenames, or API response bodies.
      errorMessage: error instanceof RequirementUploadError ? "Handled upload error" : error instanceof Error ? error.message.slice(0, 300) : "Unknown error",
      serviceWorkerControlled: typeof navigator !== "undefined" && !!navigator.serviceWorker?.controller,
    };
    console.error("[requirements:client-upload]", diagnostic);
    // Separate small request: can reach Vercel even when a large upload fails.
    // Best effort only; a fully offline device cannot deliver diagnostics either.
    void fetcher("/api/diagnostics/requirement-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(diagnostic),
      keepalive: true,
    }).catch(() => {});

    const message = error instanceof RequirementUploadError ? error.message
      : online === false ? "Your device is offline. Reconnect and retry."
      : stage === "read_response" ? "The upload response was interrupted. Please check your connection and try again."
      : stage === "prepare" ? "The upload could not be prepared on this device. Please reselect your attachments and try again."
      : "The upload connection failed before a response was received. Please check your connection and try again.";
    throw new RequirementUploadError(message.includes(`Reference: ${requestId}`) ? message : `${message} Reference: ${requestId}`);
  }
}
