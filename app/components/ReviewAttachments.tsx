"use client";

import Image from "next/image";
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import EditorIcon from "./EditorIcon";
import ReviewAttachmentViewer, { isReviewImage } from "./ReviewAttachmentViewer";

export interface ReviewAttachment { url: string; file_name: string; storage_path: string }
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv"];

export default function ReviewAttachments({ existing, additions, onChange, userId, disabled, onBusyChange }: {
  existing: ReviewAttachment[]; additions: ReviewAttachment[];
  onChange: Dispatch<SetStateAction<ReviewAttachment[]>>;
  userId: number; disabled: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const closeViewer = useCallback(() => setViewing(null), []);
  const attachments = [...existing, ...additions];
  async function upload(files: File[]) {
    setError("");
    if (additions.length + files.length > 3) { setError("You can add up to 3 new attachments during this review."); return; }
    if (files.some(file => !TYPES.includes(file.type) || file.size > 5 * 1024 * 1024)) {
      setError("Choose images, PDF, Excel or CSV files, up to 5 MB each."); return;
    }
    setUploading(true); onBusyChange(true);
    try {
      for (const file of files) {
        const data = new FormData(); data.append("file", file); data.append("userId", String(userId));
        const res = await fetch("/api/upload/chat", { method: "POST", body: data });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Attachment upload failed");
        onChange(previous => [...previous, { url: json.url, file_name: json.file_name,
          storage_path: `reqflow_attachments:${json.storage_path}` }]);
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Attachment upload failed"); }
    finally { setUploading(false); onBusyChange(false); }
  }
  return <><div className="space-y-3">
    <div className="flex items-center justify-between"><h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><EditorIcon name="attachment" className="h-4 w-4 text-gray-400" />Attachments</h3><span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-500">{existing.length + additions.length}</span></div>
    <div className="grid grid-cols-2 gap-2.5">{attachments.map((attachment, index) => <div key={`${attachment.url}-${index}`} className="relative min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white">
      <button type="button" onClick={() => setViewing(index)} aria-label={`View ${attachment.file_name || "attachment"}`} className="block w-full text-left text-xs text-gray-700 active:bg-blue-50">
        {isReviewImage(attachment)
          ? <Image unoptimized width={160} height={112} src={attachment.url} alt={attachment.file_name} className="h-28 w-full bg-gray-50 object-cover" />
          : <div className="flex h-24 items-center justify-center bg-gray-50 text-blue-400"><EditorIcon name="file" className="h-8 w-8" /></div>}
        <div className="flex items-start gap-1.5 p-2.5"><span className="min-w-0 flex-1 break-words leading-relaxed">{attachment.file_name || "Attachment"}</span><EditorIcon name="zoomIn" className="mt-0.5 h-3 w-3 text-gray-400" /></div>
      </button>
      {index >= existing.length && <><span className="pointer-events-none absolute left-2 top-2 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-700">New</span><button type="button" aria-label={`Remove ${attachment.file_name}`} disabled={disabled || uploading} onClick={() => onChange(previous => previous.filter((_, i) => i !== index - existing.length))} className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full border border-red-100 bg-red-50 text-red-600 shadow-sm active:bg-red-100 disabled:opacity-50"><EditorIcon name="trash" className="h-4 w-4" /></button></>}
    </div>)}</div>
    <input ref={picker} type="file" multiple accept={TYPES.join(",")} className="hidden" onChange={event => {
      const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) void upload(files);
    }} />
    <button type="button" disabled={disabled || uploading || additions.length >= 3} onClick={() => picker.current?.click()} className="flex min-h-16 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 bg-gray-50 px-3 py-3 text-sm font-semibold text-gray-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50"><EditorIcon name={uploading ? "loader" : "attachment"} className={`h-4 w-4 ${uploading ? "animate-spin" : ""}`} />{uploading ? "Uploading attachments…" : "Add attachments"}</button>
    <p className="text-[11px] leading-relaxed text-gray-400">Images, PDF, Excel or CSV · 5 MB per file · {3 - additions.length} new {3 - additions.length === 1 ? "file" : "files"} remaining. Original attachments are kept.</p>
    {error && <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600"><EditorIcon name="alert" />{error}</p>}
  </div>{viewing !== null && <ReviewAttachmentViewer attachments={attachments} initialIndex={viewing} onClose={closeViewer} />}</>;
}
