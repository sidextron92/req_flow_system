// Multipart serialization converts LF and lone CR line breaks to CRLF.
// Count each line break once on both sides of the upload boundary.
export function formTextLength(value: string): number {
  return value.replace(/\r\n?/g, "\n").length;
}

export function matchesFormTextLength(value: string, expectedLength: number): boolean {
  // Older clients send the raw textarea length. Preserve support for clients
  // whose original text already used CRLF as well as the usual LF text.
  return value.length === expectedLength || formTextLength(value) === expectedLength;
}
