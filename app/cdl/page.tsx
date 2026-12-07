"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface ReviewItem {
  id: string; type: string; status: string; label_name: string | null; category_name: string | null;
  submitted_at: string; expiry_date: string | null;
  creator: { name: string; darkstore_name: string | null } | null;
}

function CDLQueue() {
  const params = useSearchParams();
  const userId = params.get("userId") ?? "";
  const [mode, setMode] = useState("pending");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const res = await fetch(`/api/requirements/cdl?userId=${userId}&mode=${mode}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setItems(json.data ?? []);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load review queue"); }
    finally { setLoading(false); }
  }, [userId, mode]);
  useEffect(() => { void load(); }, [load]);
  return (
    <main className="min-h-screen bg-gray-50 max-w-md mx-auto p-4 space-y-4">
      <header className="flex items-center justify-between gap-3 py-2">
        <a href={`/?userId=${userId}`} className="text-blue-600 text-sm">← Home</a>
        <h1 className="font-bold text-lg">CDL Review Queue</h1>
        <button onClick={load} className="text-sm text-blue-600">Refresh</button>
      </header>
      <div className="flex gap-2 overflow-x-auto">
        {[["pending", "Pending review"], ["reviewed", "Reviewed by me"], ["unallocated", "Unallocated"], ["supply_unassigned", "Supply unassigned"]].map(([key, label]) => (
          <button key={key} onClick={() => setMode(key)} className={`rounded-full px-3 py-2 text-xs shrink-0 ${mode === key ? "bg-gray-900 text-white" : "bg-white border border-gray-200"}`}>{label}</button>
        ))}
      </div>
      {mode === "unallocated" && <p className="text-sm text-gray-500">Correct the warehouse × supercategory mapping in Supabase, then open the requirement as the mapped CDL to review it.</p>}
      {mode === "supply_unassigned" && <p className="text-sm text-gray-500">Requirements released to supply with no supply owner, including directly released restocks. Correct their supply assignment in Supabase.</p>}
      {error && <p role="alert" className="text-red-600 text-sm">{error}</p>}
      {loading ? <p className="text-sm text-gray-500">Loading…</p> : !error && !items.length ? <p className="text-sm text-gray-500 py-10 text-center">No requirements in this queue.</p> : !error && items.map(item => (
        <a key={item.id} href={`/requirements/${item.id}?userId=${userId}&from=cdl`} className="block bg-white rounded-2xl p-4 border border-gray-200 space-y-2">
          <div className="flex justify-between gap-2 text-xs text-gray-500"><span>{item.type.replaceAll("_", " ")}</span><span>{item.status.replaceAll("_", " ")}</span></div>
          <h2 className="font-semibold">{item.label_name || item.category_name || "Requirement"}</h2>
          <p className="text-sm text-gray-600">{item.category_name} · {item.creator?.name} · {item.creator?.darkstore_name}</p>
          <p className="text-xs text-gray-500">Submitted {new Date(item.submitted_at).toLocaleString("en-IN")}{item.expiry_date ? ` · Due ${item.expiry_date}` : ""}</p>
        </a>
      ))}
    </main>
  );
}

export default function CDLPage() {
  return <Suspense fallback={<p className="p-4">Loading…</p>}><CDLQueue /></Suspense>;
}
