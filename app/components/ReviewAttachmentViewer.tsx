"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import EditorIcon from "./EditorIcon";
import type { ReviewAttachment } from "./ReviewAttachments";

export function isReviewImage(attachment: ReviewAttachment) {
  return /\.(jpe?g|png|webp|gif)(?:[?#]|$)/i.test(attachment.url) || /\.(jpe?g|png|webp|gif)$/i.test(attachment.file_name);
}

export default function ReviewAttachmentViewer({ attachments, initialIndex, onClose }: {
  attachments: ReviewAttachment[]; initialIndex: number; onClose: () => void;
}) {
  const [index, setIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ x: number; y: number; distance: number; scale: number; pan: { x: number; y: number }; pinched: boolean } | null>(null);
  const attachment = attachments[index];
  const image = isReviewImage(attachment);

  function navigate(delta: number) {
    setIndex(value => Math.min(attachments.length - 1, Math.max(0, value + delta)));
    setScale(1); setPan({ x: 0, y: 0 }); setError(""); gesture.current = null;
  }

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        setIndex(value => Math.min(attachments.length - 1, Math.max(0, value + (event.key === "ArrowLeft" ? -1 : 1))));
        setScale(1); setPan({ x: 0, y: 0 }); setError("");
      }
      if (event.key === "Tab") {
        const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), iframe, audio[controls]');
        if (!controls?.length) return;
        const first = controls[0]; const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
      previousFocus?.focus();
    };
  }, [attachments.length, onClose]);

  function startGesture(event: TouchEvent) {
    const first = event.touches[0];
    const second = event.touches[1];
    gesture.current = { x: first.clientX, y: first.clientY, scale, pan,
      distance: second ? Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) : 0,
      pinched: Boolean(second) };
  }
  function moveGesture(event: TouchEvent) {
    const start = gesture.current;
    if (!start) return;
    const first = event.touches[0]; const second = event.touches[1];
    if (second && start.distance) {
      const nextScale = Math.min(4, Math.max(1, start.scale * Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) / start.distance));
      setScale(nextScale);
      if (nextScale === 1) setPan({ x: 0, y: 0 });
      start.pinched = true;
    } else if (scale > 1 && !second) setPan({ x: start.pan.x + first.clientX - start.x, y: start.pan.y + first.clientY - start.y });
  }
  function endGesture(event: TouchEvent) {
    const start = gesture.current;
    if (start && !event.touches.length && scale === 1 && !start.pinched) {
      const touch = event.changedTouches[0];
      if (Math.abs(touch.clientX - start.x) > 60 && Math.abs(touch.clientY - start.y) < 80) navigate(touch.clientX > start.x ? -1 : 1);
    }
    gesture.current = null;
  }

  async function download() {
    setDownloading(true); setError("");
    try {
      const res = await fetch(attachment.url);
      if (!res.ok) throw new Error("Download failed. Please try again.");
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a"); link.href = url; link.download = attachment.file_name || "attachment";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("Could not download this attachment. Please try again."); }
    finally { setDownloading(false); }
  }

  const control = "flex h-11 min-w-11 items-center justify-center rounded-full bg-white/15 px-3 text-white active:bg-white/30 disabled:opacity-30";
  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="Attachment viewer" className="fixed inset-0 z-[100] flex flex-col bg-gray-950 text-white" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <header className="flex shrink-0 items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{attachment.file_name || "Attachment"}</p><p className="mt-0.5 text-xs text-white/60">{index + 1} of {attachments.length}</p></div>
        <button type="button" className={control} onClick={download} disabled={downloading} aria-label="Download attachment"><EditorIcon name={downloading ? "loader" : "download"} className={`h-5 w-5 ${downloading ? "animate-spin" : ""}`} /></button>
        <button ref={closeButton} type="button" className={control} onClick={onClose} aria-label="Close attachment viewer"><EditorIcon name="close" className="h-5 w-5" /></button>
      </header>
      {error && <p role="alert" className="px-4 pb-2 text-xs text-red-300">{error}</p>}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {image ? <div className="relative h-full w-full touch-none" onTouchStart={startGesture} onTouchMove={moveGesture} onTouchEnd={endGesture} onTouchCancel={() => { gesture.current = null; }}>
          <Image key={attachment.url} unoptimized fill sizes="100vw" src={attachment.url} alt={attachment.file_name || "Attachment preview"} draggable={false} className="select-none object-contain" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})` }} onError={() => setError("Could not display this image. Try downloading it instead.")} />
        </div> : /\.pdf(?:[?#]|$)/i.test(attachment.url) ? <iframe title={attachment.file_name || "PDF preview"} src={attachment.url} className="h-full w-full border-0 bg-white" />
          : /\.(webm|mp3|wav|m4a|mp4|ogg)(?:[?#]|$)/i.test(attachment.url) ? <audio controls src={attachment.url} className="mx-4 w-full" aria-label={attachment.file_name || "Audio attachment"} />
            : <div className="flex flex-col items-center gap-4 px-6 text-center"><EditorIcon name="file" className="h-14 w-14 text-white/50" /><p className="text-sm text-white/70">Preview isn’t available for this file type.</p><button type="button" onClick={download} disabled={downloading} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold text-gray-900 disabled:opacity-50"><EditorIcon name="download" />Download file</button></div>}
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-2 px-4 py-3">
        <button type="button" className={control} onClick={() => navigate(-1)} disabled={index === 0} aria-label="Previous attachment"><EditorIcon name="previous" className="h-5 w-5" /></button>
        {image && <div className="flex items-center gap-2">
          <button type="button" className={control} disabled={scale <= 1} onClick={() => { setScale(value => Math.max(1, value - 0.5)); setPan({ x: 0, y: 0 }); }} aria-label="Zoom out"><EditorIcon name="zoomOut" className="h-5 w-5" /></button>
          <button type="button" className={`${control} text-xs`} onClick={() => { setScale(1); setPan({ x: 0, y: 0 }); }} aria-label="Reset zoom">{Math.round(scale * 100)}%</button>
          <button type="button" className={control} disabled={scale >= 4} onClick={() => setScale(value => Math.min(4, value + 0.5))} aria-label="Zoom in"><EditorIcon name="zoomIn" className="h-5 w-5" /></button>
        </div>}
        <button type="button" className={control} onClick={() => navigate(1)} disabled={index === attachments.length - 1} aria-label="Next attachment"><EditorIcon name="next" className="h-5 w-5" /></button>
      </footer>
    </div>, document.body,
  );
}
