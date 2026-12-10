"use client";

import { useCallback, useEffect, useState } from "react";
import VoiceRemarksRecorder from "./VoiceRemarksRecorder";
import ReviewAttachments, { type ReviewAttachment } from "./ReviewAttachments";
import { todayInIndia } from "@/lib/date";
import EditorIcon from "./EditorIcon";

interface Product { product_name: string; product_id: string | null; notes: string | null }
interface ReviewRequirement {
  id: string; type: string; label_name: string | null; label_id: string | null; is_generic: boolean;
  category_name: string | null; expiry_date: string | null; qty_required: string | null;
  expected_price: number | null; remarks: string | null; updated_at: string;
  requirement_products: Product[];
  attachments: ReviewAttachment[];
  notes: string | null;
  cdl_name: string | null;
}
interface Pick { name: string; id: string }

function CatalogField({ kind, value, id, onPick, inputId }: {
  kind: "label" | "product"; value: string; id: string | null; onPick: (pick: Pick) => void; inputId: string;
}) {
  const [options, setOptions] = useState<Pick[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function search() {
    if (kind !== "label") return;
    setLoading(true); setError("");
    try {
      const res = await fetch("/api/brand-product/fuzzy-search", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label_name: value }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Catalog search failed");
      const group = json.label;
      const results = group?.exact ? [group.exact] : group?.suggestions ?? [];
      setOptions((results ?? []).map((p: Record<string, string>) => ({ name: p.brand_name, id: p.brand_id })));
      if (!results?.length) setError("No catalog matches. You can keep the typed value for non-restock requirements.");
    } catch (e) { setError(e instanceof Error ? e.message : "Catalog search failed"); }
    finally { setLoading(false); }
  }
  return <div className="space-y-2">
    <div className="flex gap-2">
      <input id={inputId} aria-label={kind === "label" ? "Label name" : "Product name"} placeholder={kind === "label" ? "Enter label or brand name" : "Enter product name"} className="w-full min-w-0 border border-gray-200 bg-white rounded-xl px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 transition-shadow" value={value}
        onChange={e => { onPick({ name: e.target.value, id: "" }); setOptions([]); }} />
      {kind === "label" && <button type="button" disabled={!value.trim() || loading} onClick={search} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"><EditorIcon name={loading ? "loader" : "search"} className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /><span>{loading ? "Finding…" : "Find"}</span></button>}
    </div>
    {id && <p className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-1 text-[11px] font-medium text-green-700"><EditorIcon name="check" className="h-3 w-3" />{kind === "label" ? "Label Linked" : "Product Linked"} <span className="font-normal text-green-600">· {id}</span></p>}
    {error && <p className="text-xs text-gray-500">{error}</p>}
    <div className="flex flex-wrap gap-1.5">{options.map(p => <button type="button" key={p.id} onClick={() => { onPick(p); setOptions([]); }} className="rounded-full border border-green-200 bg-green-50 text-green-800 px-2.5 py-1.5 text-xs hover:bg-green-100">{p.name}</button>)}</div>
  </div>;
}

export default function CDLReview({ requirement: req, userId, creatorName, creatorPhone, onComplete, onEditingChange }: {
  requirement: ReviewRequirement; userId: number; creatorName: string; creatorPhone: string | null; onComplete: () => void;
  onEditingChange: (editing: boolean) => void;
}) {
  const [allowed, setAllowed] = useState(false);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [fields, setFields] = useState({ label_name: req.label_name ?? "", label_id: req.label_id,
    category_name: req.category_name ?? "", expiry_date: req.expiry_date ?? "", qty_required: req.qty_required ?? "",
    expected_price: req.expected_price == null ? "" : String(req.expected_price), remarks: req.remarks ?? "", is_generic: req.is_generic });
  const [additions, setAdditions] = useState<ReviewAttachment[]>([]);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const appendTranscript = useCallback((text: string) => setFields(previous => ({ ...previous,
    remarks: previous.remarks ? `${previous.remarks}\n\n${text}` : text })), []);
  const [products, setProducts] = useState<Product[]>(req.requirement_products.map(p => ({ product_name: p.product_name, product_id: p.product_id, notes: p.notes })));
  const [reason, setReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  function cancelRejection() {
    setRejecting(false);
    setReason("");
    setError("");
  }
  useEffect(() => {
    let active = true;
    fetch(`/api/requirements/${req.id}/review?userId=${userId}`).then(async res => {
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      if (active) { setAllowed(json.canReview); setCategories(json.categories); onEditingChange(json.canReview); }
    }).catch(() => { if (active) setError("Unable to load review permissions. Refresh to retry."); });
    return () => { active = false; };
  }, [req.id, userId, onEditingChange]);
  async function decide(action: "APPROVE" | "REJECT") {
    if (busy || voiceBusy || uploadBusy) return;
    if (action === "APPROVE" && rejecting) return;
    if (action === "REJECT" && !reason.trim()) { setError("Enter a rejection reason."); return; }
    const today = todayInIndia();
    if (action === "APPROVE" && (!fields.expiry_date || fields.expiry_date < today)) { setError("Expiry date must be today or later."); return; }
    setBusy(true); setError("");
    try {
      const res = await fetch(`/api/requirements/${req.id}/review`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, action, updatedAt: req.updated_at,
          fields: action === "REJECT" ? { reason } : { ...fields, products, new_attachments: additions, expected_price: fields.expected_price === "" ? null : Number(fields.expected_price) } }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setAllowed(false);
      if (json.data.status === "PENDING_CDL_REVIEW") setMessage("Changes saved. Review transferred to the CDL for the updated category; an unmapped category remains unallocated.");
      else onComplete();
    } catch (e) { setError(e instanceof Error ? e.message : "Review failed"); }
    finally { setBusy(false); }
  }
  if (message) return <div role="status" className="rounded-2xl border border-blue-100 bg-blue-50 p-4 text-sm text-blue-800"><p>{message}</p><button onClick={onComplete} className="mt-3 inline-flex items-center gap-1.5 font-semibold"><EditorIcon name="refresh" />Refresh requirement</button></div>;
  if (!allowed) return error ? <p className="text-sm text-red-600">{error}</p> : null;
  const today = todayInIndia();
  const inputClass = "mt-1.5 block w-full min-w-0 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none transition-shadow focus:border-blue-400 focus:ring-2 focus:ring-blue-100";
  return <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
    <header className="border-b border-gray-100 bg-gradient-to-br from-blue-50 to-white p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-700"><EditorIcon name="edit" className="h-5 w-5" /></div>
        <div className="min-w-0"><h2 className="font-semibold text-gray-900">Review requirement</h2><p className="mt-1 text-xs leading-relaxed text-gray-500">Refine the details before releasing this request to supply.</p></div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-100 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700"><EditorIcon name="tag" className="h-3.5 w-3.5" />{{ RESTOCK: "Restock", NEW_VARIETY: "New Variety", NEW_LABEL: "New Label" }[req.type] ?? req.type}</span>
        {req.cdl_name && <span className="text-xs text-gray-500">CDL · <span className="font-medium text-gray-700">{req.cdl_name}</span></span>}
      </div>
      <div className="mt-3 flex items-center gap-2 text-xs text-gray-500">
        <p>Created by · <span className="font-semibold text-gray-800">{creatorName}</span></p>
        {creatorPhone?.trim() && <a href={`tel:${creatorPhone.trim()}`} aria-label={`Call ${creatorName}`} title={`Call ${creatorName}`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 transition-colors hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
          <EditorIcon name="phone" className="h-4 w-4" />
        </a>}
      </div>
    </header>
    <fieldset disabled={busy} className="divide-y divide-gray-100 disabled:opacity-60">
      <div className="space-y-4 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><EditorIcon name="tag" className="h-4 w-4 text-gray-400" />Requirement details</h3>
        {req.type === "NEW_VARIETY" && <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${fields.is_generic ? "border-violet-200 bg-violet-50" : "border-gray-200 bg-gray-50"}`}>
          <input type="checkbox" className="mt-0.5 h-4 w-4 rounded accent-violet-600" checked={fields.is_generic} onChange={event => setFields(previous => ({ ...previous, is_generic: event.target.checked, label_id: event.target.checked ? null : previous.label_id }))} />
          <span><span className="block text-sm font-medium text-gray-800">Generic requirement</span><span className="mt-0.5 block text-xs leading-relaxed text-gray-500">No specific label required.</span></span>
        </label>}
        <div className="space-y-1.5"><label htmlFor="cdl-label" className="text-xs font-medium text-gray-600">Label name {fields.is_generic && <span className="font-normal text-gray-400">· Optional</span>}</label>
          <CatalogField inputId="cdl-label" kind="label" value={fields.label_name} id={fields.label_id} onPick={p => { setFields(f => ({ ...f, label_name: p.name, label_id: f.is_generic ? null : p.id || null })); setProducts(ps => ps.map(x => ({ ...x, product_id: null }))); }} />
        </div>
        <label className="block text-xs font-medium text-gray-600">Category
          <select value={fields.category_name} onChange={e => setFields(f => ({ ...f, category_name: e.target.value }))} className={inputClass}>
            <option value="">Select category</option>{categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0 text-xs font-medium text-gray-600"><span className="flex items-center gap-1.5"><EditorIcon name="calendar" className="h-3.5 w-3.5 text-gray-400" />Expiry date</span><input type="date" min={today} value={fields.expiry_date} onChange={e => setFields(f => ({ ...f, expiry_date: e.target.value }))} className={inputClass} /></label>
          <label className="block min-w-0 text-xs font-medium text-gray-600">Quantity<input placeholder="e.g. 50 pairs" value={fields.qty_required} onChange={e => setFields(f => ({ ...f, qty_required: e.target.value }))} className={inputClass} /></label>
        </div>
        <label className="block text-xs font-medium text-gray-600">Expected price per unit <span className="font-normal text-gray-400">· Including tax</span>
          <div className="relative"><span className="pointer-events-none absolute left-3 top-3 text-sm text-gray-400">₹</span><input type="number" min="0.01" step="0.01" placeholder="0.00" value={fields.expected_price} onChange={e => setFields(f => ({ ...f, expected_price: e.target.value }))} className={`${inputClass} pl-7`} /></div>
        </label>
      </div>
      <div className="space-y-3 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><EditorIcon name="remarks" className="h-4 w-4 text-gray-400" />Notes & remarks</h3>
        {req.notes && <details className="rounded-xl bg-gray-50 px-3 py-2.5"><summary className="cursor-pointer text-xs font-medium text-gray-600">Original trader notes</summary><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-gray-600">{req.notes}</p></details>}
        <label className="block text-xs font-medium text-gray-600">Remarks<textarea rows={4} placeholder="Add clear, actionable context for the supply team…" value={fields.remarks} onChange={e => setFields(f => ({ ...f, remarks: e.target.value }))} className={`${inputClass} min-h-32 resize-y leading-relaxed`} /></label>
        <VoiceRemarksRecorder disabled={busy || uploadBusy} onTranscript={appendTranscript} onBusyChange={setVoiceBusy} />
      </div>
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between"><h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><EditorIcon name="products" className="h-4 w-4 text-gray-400" />Products</h3><span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-500">{products.length}</span></div>
        {!products.length && <p className="rounded-xl bg-gray-50 p-3 text-xs text-gray-500">Add a product if it helps clarify this requirement.</p>}
        {products.map((p, index) => <div key={index} className="space-y-2.5 rounded-xl border border-gray-200 bg-gray-50/60 p-3">
          <div className="flex items-center justify-between"><label htmlFor={`cdl-product-${index}`} className="text-xs font-semibold text-gray-600">Product {index + 1}</label><button type="button" aria-label={`Remove product ${index + 1}`} onClick={() => setProducts(ps => ps.filter((_, i) => i !== index))} className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600 active:bg-red-100"><EditorIcon name="trash" /></button></div>
          <CatalogField inputId={`cdl-product-${index}`} kind="product" value={p.product_name} id={p.product_id} onPick={pick => {
            setProducts(ps => ps.map((x, i) => i === index ? { ...x, product_name: pick.name, product_id: pick.id || null } : x));
          }} />
          <input aria-label={`Product ${index + 1} notes`} placeholder="Product notes · size, colour, variant…" value={p.notes ?? ""} onChange={e => setProducts(ps => ps.map((x, i) => i === index ? { ...x, notes: e.target.value } : x))} className={`${inputClass} mt-0`} />
        </div>)}
        <button type="button" onClick={() => setProducts(ps => [...ps, { product_name: "", product_id: null, notes: null }])} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-blue-200 bg-blue-50/40 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50"><EditorIcon name="plus" />Add product</button>
      </div>
      <div className="p-4"><ReviewAttachments existing={req.attachments} additions={additions} onChange={setAdditions} userId={userId} disabled={busy || voiceBusy} onBusyChange={setUploadBusy} /></div>
      <div className="space-y-3 bg-gray-50/60 p-4">
        {rejecting && <div className="rounded-xl border border-red-100 bg-red-50/60 p-3"><div className="flex items-center justify-between"><label htmlFor="cdl-rejection" className="text-xs font-semibold text-red-800">Reason for rejection</label><button type="button" onClick={cancelRejection} aria-label="Cancel rejection" className="rounded-lg p-1 text-red-400 active:bg-red-100"><EditorIcon name="close" /></button></div><textarea id="cdl-rejection" placeholder="Explain why this request should not go to supply…" rows={3} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} className={`${inputClass} border-red-200`} /></div>}
        {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-100 bg-red-50 p-3 text-xs leading-relaxed text-red-700"><EditorIcon name="alert" />{error}</div>}
        {(voiceBusy || uploadBusy) && <p role="status" className="flex items-center gap-1.5 text-xs text-gray-500"><EditorIcon name="loader" className="h-3 w-3 animate-spin" />{voiceBusy ? "Finish recording or transcription to continue." : "Please wait for attachments to finish uploading."}</p>}
        <div className="flex gap-2">
          <button type="button" disabled={voiceBusy || uploadBusy} onClick={() => rejecting ? decide("REJECT") : setRejecting(true)} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-3 py-3 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"><EditorIcon name="close" />{rejecting ? "Confirm reject" : "Reject"}</button>
          {rejecting ? <button type="button" onClick={cancelRejection} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-700 active:bg-gray-100"><EditorIcon name="close" />Cancel</button>
            : <button type="button" disabled={voiceBusy || uploadBusy} onClick={() => decide("APPROVE")} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 px-3 py-3 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"><EditorIcon name={busy ? "loader" : "check"} className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />{busy ? "Saving…" : "Approve"}</button>}
        </div>
      </div>
    </fieldset>
  </section>;
}
