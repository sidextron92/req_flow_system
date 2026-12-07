"use client";

import { useEffect, useRef, useState } from "react";
import { normalizeRecordedAudio } from "@/lib/audio";
import EditorIcon from "./EditorIcon";

export default function VoiceRemarksRecorder({ disabled, onTranscript, onBusyChange }: {
  disabled: boolean;
  onTranscript: (text: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [canRetry, setCanRetry] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [clipUrl, setClipUrl] = useState("");
  const [added, setAdded] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const audio = useRef<Blob | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const preview = useRef("");
  const startedAt = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
      if (timer.current) clearInterval(timer.current);
      if (recorder.current) {
        recorder.current.onstop = null;
        if (recorder.current.state !== "inactive") recorder.current.stop();
      }
      stream.current?.getTracks().forEach(track => track.stop());
      if (preview.current) URL.revokeObjectURL(preview.current);
    };
  }, []);

  async function transcribe(blob: Blob) {
    setTranscribing(true); setError(""); setCanRetry(false); setAdded(false); onBusyChange(true);
    const controller = new AbortController();
    request.current = controller;
    let prepared = false;
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      setPreparing(true);
      // Do not relabel compressed bytes as WAV: decode the complete container first.
      const wav = blob.type === "audio/wav" ? blob : await normalizeRecordedAudio(blob);
      if (!mounted.current) return;
      if (wav.size > 10 * 1024 * 1024) throw new Error("This recording is too long. Please record a shorter voice note.");
      audio.current = wav;
      prepared = true;
      if (preview.current) URL.revokeObjectURL(preview.current);
      preview.current = URL.createObjectURL(wav); setClipUrl(preview.current);
      setPreparing(false);
      const data = new FormData();
      data.append("audio", new File([wav], "cdl-remarks.wav", { type: "audio/wav" }));
      const res = await fetch("/api/transcribe", { method: "POST", body: data, signal: controller.signal });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Transcription failed");
      if (!json.transcript?.trim()) throw new Error("No speech detected. Please record again.");
      if (mounted.current) { onTranscript(json.transcript.trim()); audio.current = null; setAdded(true); }
    } catch (e) {
      if (mounted.current) {
        setError(controller.signal.aborted ? "Transcription timed out. Please retry." : e instanceof Error ? e.message : "Transcription failed");
        setCanRetry(prepared);
      }
    } finally {
      clearTimeout(timeout);
      if (mounted.current) { setTranscribing(false); setPreparing(false); onBusyChange(false); }
    }
  }

  async function start() {
    if (starting || recording || transcribing || disabled) return;
    setError(""); setCanRetry(false); setAdded(false); setStarting(true); onBusyChange(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Voice recording is not supported in this browser.");
      }
      const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      if (!mounted.current) { media.getTracks().forEach(track => track.stop()); return; }
      stream.current = media;
      const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"]
        .find(type => MediaRecorder.isTypeSupported(type));
      const next = new MediaRecorder(media, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      next.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      next.onstop = () => {
        if (timer.current) clearInterval(timer.current);
        media.getTracks().forEach(track => track.stop());
        if (!mounted.current) return;
        setRecording(false);
        if (performance.now() - startedAt.current < 700 || !chunks.length) {
          setError("The recording is too short. Please record for at least one second."); onBusyChange(false); return;
        }
        const blob = new Blob(chunks, { type: chunks[0]?.type || next.mimeType || mime || "audio/webm" });
        audio.current = blob;
        void transcribe(blob);
      };
      next.onerror = () => {
        next.onstop = null;
        if (timer.current) clearInterval(timer.current);
        media.getTracks().forEach(track => track.stop());
        setRecording(false); onBusyChange(false); setError("Recording failed. Please try again.");
      };
      recorder.current = next;
      next.start(); startedAt.current = performance.now(); setSeconds(0); setRecording(true);
      timer.current = setInterval(() => setSeconds(value => value + 1), 1000);
    } catch (e) {
      stream.current?.getTracks().forEach(track => track.stop());
      if (mounted.current) { setError(e instanceof Error ? e.message : "Microphone access failed"); onBusyChange(false); }
    } finally { if (mounted.current) setStarting(false); }
  }

  return <div className={`rounded-xl border p-3 space-y-3 ${recording ? "border-red-200 bg-red-50/60" : "border-blue-100 bg-blue-50/50"}`}>
    {recording && <span role="status" className="flex items-center gap-1.5 text-xs font-medium text-red-600"><span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}
    {recording ? <button type="button" disabled={seconds < 1} onClick={() => { if (recorder.current?.state === "recording") recorder.current.stop(); }} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><EditorIcon name="stop" />Stop & transcribe</button>
      : <button type="button" disabled={disabled || starting || transcribing} onClick={start} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50"><EditorIcon name={starting || transcribing ? "loader" : "mic"} className={`h-4 w-4 ${starting || transcribing ? "animate-spin" : ""}`} />{starting ? "Opening microphone…" : preparing ? "Preparing audio…" : transcribing ? "Transcribing…" : clipUrl ? "Record again" : "Record remarks"}</button>}
    {clipUrl && !recording && <audio controls preload="metadata" src={clipUrl} className="h-9 w-full" aria-label="Recorded CDL remarks" />}
    {added && <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-green-700"><EditorIcon name="check" />Transcript added. You can edit it above.</p>}
    {error && <div role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700"><p className="leading-relaxed">{error}</p>{canRetry && <button type="button" disabled={disabled || starting || recording || transcribing} onClick={() => audio.current && transcribe(audio.current)} className="mt-2 inline-flex items-center gap-1.5 font-semibold disabled:opacity-50"><EditorIcon name="refresh" />Retry transcription</button>}</div>}
  </div>;
}
