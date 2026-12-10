"use client";

import { CATEGORY_NAMES } from "@/lib/ai.config";
import { getTradingWindowText } from "@/lib/trading-window";
import CDLReview from "@/app/components/CDLReview";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";

// ─── Types ────────────────────────────────────────────────────────────────────

interface RequirementProduct {
  id: string;
  product_id: string | null;
  product_name: string;
  notes: string | null;
}

interface CommentEntry {
  userId: number;
  name: string;
  date: string;
  comment: string;
  isSystemUpdate?: boolean;
  attachments?: string[];
}

interface StatusUpdateEntry {
  id:          string;
  change_type: string;
  message:     string;
  changed_at:  string;
}

interface Attachment {
  url: string;
  file_name: string;
  storage_path: string;
}

interface MappedProduct {
  id: string;
  productid: string;
  brandid: string | null;
  productname: string | null;
  variantid: string;
  landingprice: number | null;
  image_url: string | null;
  article_code: string | null;
  colorname: string | null;
  availablestock: string | null;
  stock_blocking_live_on: string | null;
  createdby: number | null;
  createdat: string;
  updatedat: string;
}

interface Requirement {
  id: string;
  type: string;
  status: string;
  cdl_user_id: number | null;
  cdl_name: string | null;
  cdl_rejection_reason: string | null;
  label_name: string | null;
  label_id: string | null;
  is_generic: boolean;
  category_id: string | null;
  category_name: string | null;
  expiry_date: string | null;
  notes: string | null;
  remarks: string | null;
  qty_required: string | null;
  expected_price: number | null;
  attachments: Attachment[];
  comment_log: (CommentEntry | CommentEntry[])[];
  created_at: string;
  updated_at: string;
  created_by: number;
  assigned_to_user_id: number | null;
  assigned_date: string | null;
  products_suggested_count: number;
  requirement_products: RequirementProduct[];
  mapped_products: MappedProduct[];
  parent_requirement_id: string | null;
}

interface AssignedUser {
  name: string;
  role: string;
  phone: string | null;
}

interface CreatedByUser {
  name: string;
  phone: string | null;
  darkstore_name: string | null;
}

interface BijnisBuyer {
  id: number;
  name: string;
  phone: string | null;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const STATUS_COLORS: Record<string, string> = {
  DRAFT:                 "bg-gray-100 text-gray-600",
  PENDING_CDL_REVIEW:     "bg-amber-100 text-amber-700",
  CDL_REJECTED:           "bg-red-100 text-red-700",
  OPEN:                  "bg-green-100 text-green-700",
  IN_PROCESS:            "bg-yellow-100 text-yellow-700",
  REVIEW_FOR_COMPLETION: "bg-purple-100 text-purple-700",
  COMPLETED:             "bg-green-100 text-green-700",
  INCOMPLETE:            "bg-red-100 text-red-700",
  PARTIALLY_COMPLETE:    "bg-orange-100 text-orange-700",
  CANNOT_BE_DONE:        "bg-gray-100 text-gray-500",
  AUTO_CLOSED:           "bg-gray-100 text-gray-400",
  AUTO_COMPLETED:        "bg-blue-100 text-blue-700",
};

// ─── Status transition rules ──────────────────────────────────────────────────

const CREATOR_TRANSITIONS: Record<string, string[]> = {
  REVIEW_FOR_COMPLETION: ["COMPLETED", "PARTIALLY_COMPLETE", "INCOMPLETE"],
  COMPLETED:             ["PARTIALLY_COMPLETE", "INCOMPLETE"],
  PARTIALLY_COMPLETE:    ["COMPLETED", "INCOMPLETE"],
  INCOMPLETE:            ["COMPLETED", "PARTIALLY_COMPLETE"],
};

const ASSIGNEE_TRANSITIONS: Record<string, string[]> = {
  OPEN:           ["IN_PROCESS", "CANNOT_BE_DONE"],
  IN_PROCESS:     ["REVIEW_FOR_COMPLETION", "CANNOT_BE_DONE"],
  CANNOT_BE_DONE: ["IN_PROCESS"],
};

const STATUS_LABELS: Record<string, string> = {
  OPEN:                  "Open",
  IN_PROCESS:            "In Process",
  REVIEW_FOR_COMPLETION: "Review for Completion",
  COMPLETED:             "Completed",
  INCOMPLETE:            "Incomplete",
  PARTIALLY_COMPLETE:    "Partially Complete",
  CANNOT_BE_DONE:        "Cannot Be Done",
  AUTO_CLOSED:           "Auto Closed",
  AUTO_COMPLETED:        "Auto Completed",
};

function getAllowedTransitions(
  currentStatus: string,
  userId: number,
  createdBy: number,
  assignedToUserId: number | null,
): string[] {
  const transitions: string[] = [];
  if (createdBy === userId) {
    transitions.push(...(CREATOR_TRANSITIONS[currentStatus] ?? []));
  }
  if (assignedToUserId === userId) {
    transitions.push(...(ASSIGNEE_TRANSITIONS[currentStatus] ?? []));
  }
  return transitions;
}

const TYPE_LABELS: Record<string, string> = {
  RESTOCK:     "Restock",
  NEW_LABEL:   "New Label",
  NEW_VARIETY: "New Variety",
};

const TYPE_COLORS: Record<string, string> = {
  RESTOCK:     "bg-indigo-50 text-indigo-600",
  NEW_LABEL:   "bg-teal-50 text-teal-700",
  NEW_VARIETY: "bg-violet-50 text-violet-700",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric",
  });
}

function formatDateTime(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("en-IN", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function daysLeft(expiryIso: string): number {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const exp = new Date(expiryIso); exp.setHours(0, 0, 0, 0);
  return Math.round((exp.getTime() - now.getTime()) / 86_400_000);
}

/** Flatten comment_log — guards against accidentally nested arrays like [{...}] */
function flattenComments(raw: (CommentEntry | CommentEntry[])[]): CommentEntry[] {
  return raw.flatMap((item) =>
    Array.isArray(item) ? item : [item]
  ).filter(
    (c): c is CommentEntry =>
      c !== null &&
      typeof c === "object" &&
      typeof (c as CommentEntry).comment === "string" &&
      typeof (c as CommentEntry).date === "string"
  );
}

/** Merge user comments with system status updates, sorted chronologically */
function mergeWithStatusUpdates(
  comments: CommentEntry[],
  statusUpdates: StatusUpdateEntry[],
): CommentEntry[] {
  const systemEntries: CommentEntry[] = statusUpdates.map((s) => ({
    userId:         -1,
    name:           "System Update",
    date:           s.changed_at,
    comment:        s.message,
    isSystemUpdate: true,
  }));
  return [...comments, ...systemEntries].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
  );
}

function isImageUrl(url: string) {
  return /\.(jpg|jpeg|png|gif|webp|avif|svg)(\?.*)?$/i.test(url);
}

// ─── Section wrapper ──────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4 flex flex-col gap-3 shadow-sm">
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">{title}</h2>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-gray-400">{label}</span>
      <span className="text-sm font-medium text-gray-800">{value ?? "—"}</span>
    </div>
  );
}

function DeadlineBadge({ expiry }: { expiry: string | null }) {
  if (!expiry) return <span className="text-gray-400 text-sm">—</span>;
  const days = daysLeft(expiry);
  let cls = "inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full ";
  let label: string;
  if (days < 0)        { cls += "bg-red-100 text-red-700";       label = `${Math.abs(days)}d overdue`; }
  else if (days === 0) { cls += "bg-red-100 text-red-700";       label = "Due today"; }
  else if (days <= 3)  { cls += "bg-orange-100 text-orange-700"; label = `${days}d left`; }
  else if (days <= 7)  { cls += "bg-yellow-100 text-yellow-700"; label = `${days}d left`; }
  else                 { cls += "bg-gray-100 text-gray-600";     label = `${days}d left`; }
  return (
    <span className={cls}>
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3M3 11h18M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
      {formatDate(expiry)} · {label}
    </span>
  );
}

// ─── Status Update ────────────────────────────────────────────────────────────

function StatusUpdateDialog({
  fromStatus,
  toStatus,
  onConfirm,
  onCancel,
  loading,
}: {
  fromStatus: string;
  toStatus: string;
  onConfirm: () => void;
  onCancel: () => void;
  loading: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-4 pb-6">
      <div className="bg-white rounded-2xl w-full max-w-md p-5 flex flex-col gap-4 shadow-xl">
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-bold text-gray-900">Update Status</h3>
          <p className="text-sm text-gray-500">
            Move from{" "}
            <span className="font-medium text-gray-700">{STATUS_LABELS[fromStatus] ?? fromStatus}</span>
            {" "}to{" "}
            <span className="font-medium text-gray-700">{STATUS_LABELS[toStatus] ?? toStatus}</span>?
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onCancel}
            disabled={loading}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={loading}
            className="flex-1 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white text-sm font-medium transition-colors"
          >
            {loading ? "Updating…" : "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}

function MissingProductsDialog({
  onSuggest,
  onCancel,
}: {
  onSuggest: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-4 pb-6">
      <div className="bg-white rounded-2xl w-full max-w-md p-5 flex flex-col gap-4 shadow-xl">
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-bold text-gray-900">Cannot Update Status</h3>
          <p className="text-sm text-gray-500">
            Please suggest atleast 1 product before updating the status to &quot;Review For Completion&quot;.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onSuggest}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
          >
            Suggest Products
          </button>
        </div>
      </div>
    </div>
  );
}

function StatusUpdater({
  req,
  userId,
  onStatusChange,
  onSuggestProducts,
}: {
  req: Requirement;
  userId: number;
  onStatusChange: (newStatus: string) => void;
  onSuggestProducts: () => void;
}) {
  const [pending, setPending]   = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [showMissingProducts, setShowMissingProducts] = useState(false);

  const allowed = getAllowedTransitions(
    req.status,
    userId,
    req.created_by,
    req.assigned_to_user_id,
  );

  if (allowed.length === 0) return null;

  async function applyTransition(newStatus: string) {
    setUpdating(true);
    setError(null);
    try {
      const res = await fetch(`/api/requirements/${req.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, newStatus }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        if (json.error?.includes("Please suggest atleast 1 product")) {
          setShowMissingProducts(true);
          return;
        }
        throw new Error(json.error ?? "Failed to update status");
      }
      onStatusChange(newStatus);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setUpdating(false);
      setPending(null);
    }
  }

  // Style: destructive-ish for CANNOT_BE_DONE, primary for others
  function btnClass(status: string) {
    if (status === "CANNOT_BE_DONE") {
      return "px-3 py-1.5 rounded-xl text-xs font-semibold border border-gray-300 text-gray-500 hover:bg-gray-100 active:bg-gray-200 transition-colors";
    }
    return "px-3 py-1.5 rounded-xl text-xs font-semibold bg-green-600 hover:bg-green-700 text-white active:bg-green-800 transition-colors";
  }

  function openTransitionDialog(s: string) {
    if (s === "REVIEW_FOR_COMPLETION" && (!req.mapped_products || req.mapped_products.length === 0)) {
      setShowMissingProducts(true);
      return;
    }
    setPending(s);
  }

  return (
    <>
      <div className="flex flex-wrap gap-2 pt-1">
        {allowed.map((s) => (
          <button key={s} onClick={() => openTransitionDialog(s)} className={btnClass(s)}>
            Mark as {STATUS_LABELS[s] ?? s}
          </button>
        ))}
      </div>
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}

      {pending && (
        <StatusUpdateDialog
          fromStatus={req.status}
          toStatus={pending}
          onConfirm={() => applyTransition(pending)}
          onCancel={() => { if (!updating) setPending(null); }}
          loading={updating}
        />
      )}

      {showMissingProducts && (
        <MissingProductsDialog
          onSuggest={() => {
            setShowMissingProducts(false);
            onSuggestProducts();
          }}
          onCancel={() => setShowMissingProducts(false)}
        />
      )}
    </>
  );
}

// ─── Reassign Bottom Sheet ────────────────────────────────────────────────────

function ReassignSheet({
  requirementId,
  currentAssigneeId,
  userId,
  onSuccess,
  onClose,
}: {
  requirementId: string;
  currentAssigneeId: number;
  userId: number;
  onSuccess: (newAssigneeId: number, newAssigneeName: string) => void;
  onClose: () => void;
}) {
  const [buyers, setBuyers]     = useState<BijnisBuyer[]>([]);
  const [search, setSearch]     = useState("");
  const [loadingList, setLoadingList] = useState(true);
  const [submitting, setSubmitting]   = useState(false);
  const [fetchError, setFetchError]   = useState<string | null>(null);
  const [pendingBuyer, setPendingBuyer] = useState<BijnisBuyer | null>(null);

  useEffect(() => {
    async function loadBuyers() {
      try {
        const res = await fetch("/api/users/bijnisBuyers");
        if (!res.ok) throw new Error("Failed to load buyers");
        const json = await res.json();
        setBuyers(json.data ?? []);
      } catch (e) {
        setFetchError(e instanceof Error ? e.message : "Failed to load");
      } finally {
        setLoadingList(false);
      }
    }
    loadBuyers();
  }, []);

  const filtered = buyers.filter(
    (b) =>
      b.id !== currentAssigneeId &&
      b.name.toLowerCase().includes(search.toLowerCase())
  );

  async function confirmReassign() {
    if (!pendingBuyer) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/requirements/${requirementId}/assign`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, newAssigneeId: pendingBuyer.id }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? "Failed to reassign");
      }
      onSuccess(pendingBuyer.id, pendingBuyer.name);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Something went wrong");
      setPendingBuyer(null);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-0">
      <div className="bg-white rounded-t-2xl w-full max-w-md flex flex-col max-h-[75vh] shadow-xl relative">
        {/* Header */}
        <div className="flex items-center justify-between px-4 pt-4 pb-3 shrink-0">
          <h3 className="text-base font-bold text-gray-900">Reassign To</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors p-1"
            aria-label="Close"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Search */}
        <div className="px-4 pb-3 shrink-0">
          <div className="relative">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400"
              fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
            </svg>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name…"
              className="w-full pl-9 pr-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-500"
              autoFocus
            />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto px-4 pb-6 min-h-0">
          {loadingList ? (
            <div className="flex flex-col gap-2 pt-1">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="flex flex-col gap-1 px-3 py-3 rounded-xl bg-gray-50">
                  <div className="h-4 w-32 bg-gray-200 rounded animate-pulse" />
                  <div className="h-3 w-24 bg-gray-200 rounded animate-pulse" />
                </div>
              ))}
            </div>
          ) : fetchError ? (
            <p className="text-sm text-red-500 text-center py-8">{fetchError}</p>
          ) : filtered.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-8">
              {search ? "No buyers match your search." : "No other buyers available."}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {filtered.map((buyer) => (
                <li key={buyer.id}>
                  <button
                    onClick={() => setPendingBuyer(buyer)}
                    disabled={submitting}
                    className="w-full flex items-center justify-between px-3 py-3 rounded-xl hover:bg-green-50 active:bg-green-100 transition-colors disabled:opacity-50 text-left"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-semibold text-gray-900">{buyer.name}</span>
                      {buyer.phone && (
                        <span className="text-xs text-gray-400">{buyer.phone}</span>
                      )}
                    </div>
                    <svg className="w-4 h-4 text-gray-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Confirmation dialog — overlaid inside the sheet */}
        {pendingBuyer && (
          <div className="absolute inset-0 rounded-t-2xl bg-white flex flex-col justify-end p-5 gap-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-bold text-gray-900">Confirm Reassignment</h3>
              <p className="text-sm text-gray-500">
                Reassign this requirement to{" "}
                <span className="font-medium text-gray-800">{pendingBuyer.name}</span>?
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setPendingBuyer(null)}
                disabled={submitting}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmReassign}
                disabled={submitting}
                className="flex-1 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white text-sm font-medium transition-colors"
              >
                {submitting ? "Reassigning…" : "Confirm"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Reopen Bottom Sheet ────────────────────────────────────────────────────

function ReopenSheet({
  requirementId,
  userId,
  onSuccess,
  onClose,
}: {
  requirementId: string;
  userId: number;
  onSuccess: (newId: string) => void;
  onClose: () => void;
}) {
  const [newDate, setNewDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const todayStr = useMemo(() => {
    const d = new Date();
    return d.toISOString().split("T")[0];
  }, []);

  async function confirmReopen() {
    if (!newDate) {
      setError("Please select a new deadline");
      return;
    }
    const selected = new Date(newDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (selected < today) {
      setError("Deadline must be today or in the future");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/requirements/${requirementId}/reopen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, newExpiryDate: newDate }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? "Failed to reopen");
      }
      const json = await res.json();
      onSuccess(json.data?.newRequirementId ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-0">
      <div className="bg-white rounded-t-2xl w-full max-w-md flex flex-col max-h-[75vh] shadow-xl relative">
        {/* Handle */}
        <div className="flex justify-center pt-3 pb-1 shrink-0">
          <div className="w-10 h-1 rounded-full bg-gray-300" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-4 pt-1 pb-3 shrink-0">
          <h3 className="text-base font-bold text-gray-900">Re-Open Requirement</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors p-1"
            aria-label="Close"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 pb-6 min-h-0 flex flex-col gap-4">
          <p className="text-sm text-gray-500">
            This will create a new requirement with the same details. The original will stay closed.
          </p>

          {/* Date input */}
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-gray-700">New deadline</label>
            <input
              type="date"
              value={newDate}
              min={todayStr}
              onChange={(e) => { setNewDate(e.target.value); setError(null); }}
              className="w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-500"
            />
          </div>

          {error && <p className="text-sm text-red-500">{error}</p>}

          <div className="flex gap-2">
            <button
              onClick={onClose}
              disabled={submitting}
              className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={confirmReopen}
              disabled={submitting}
              className="flex-1 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white text-sm font-medium transition-colors"
            >
              {submitting ? "Re-Opening…" : "Re-Open"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Category Edit Bottom Sheet ───────────────────────────────────────────────

function CategoryEditSheet({
  requirementId,
  currentCategory,
  userId,
  onSuccess,
  onClose,
}: {
  requirementId: string;
  currentCategory: string | null;
  userId: number;
  onSuccess: (newCategory: string) => void;
  onClose: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingCategory, setPendingCategory] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  async function confirmChange() {
    if (!pendingCategory) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/requirements/${requirementId}/category`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, newCategory: pendingCategory }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? "Failed to update category");
      }
      onSuccess(pendingCategory);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  const filteredCategories = CATEGORY_NAMES.filter((cat) =>
    cat.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-0">
      <div className="bg-white rounded-t-2xl w-full max-w-md flex flex-col max-h-[75vh] shadow-xl relative">
        {/* Header */}
        <div className="flex items-center justify-between px-4 pt-4 pb-3 shrink-0">
          <h3 className="text-base font-bold text-gray-900">Change Category</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors p-1"
            aria-label="Close"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Search */}
        <div className="px-4 pb-3 shrink-0">
          <div className="relative">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400"
              fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
            </svg>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search categories…"
              className="w-full pl-9 pr-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-500"
              autoFocus
            />
          </div>
        </div>

        {/* Category list */}
        <div className="flex-1 overflow-y-auto px-4 pb-6 min-h-0">
          {error && (
            <p className="text-sm text-red-500 text-center py-4">{error}</p>
          )}
          {filteredCategories.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-8">
              {search ? "No categories match your search." : "No categories available."}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {filteredCategories.map((cat) => {
                const isCurrent = cat === currentCategory;
                const isPending = cat === pendingCategory;
                return (
                  <li key={cat}>
                    <button
                      onClick={() => {
                        if (isCurrent) {
                          onClose();
                        } else {
                          setPendingCategory(cat);
                        }
                      }}
                      disabled={submitting}
                      className={`w-full flex items-center justify-between px-3 py-3 rounded-xl text-left transition-colors disabled:opacity-50 ${
                        isPending
                          ? "bg-green-50 ring-1 ring-green-200"
                          : isCurrent
                            ? "bg-gray-50 text-gray-900"
                            : "hover:bg-gray-50 active:bg-gray-100"
                      }`}
                    >
                      <span className="text-sm font-medium text-gray-900">{cat}</span>
                      {isCurrent && (
                        <span className="text-xs text-gray-400">Current</span>
                      )}
                      {isPending && (
                        <svg className="w-4 h-4 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Confirmation overlay */}
        {pendingCategory && (
          <div className="absolute inset-0 rounded-t-2xl bg-white flex flex-col justify-end p-5 gap-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-bold text-gray-900">Confirm Category Change</h3>
              <p className="text-sm text-gray-500">
                Change category to{" "}
                <span className="font-medium text-gray-800">{pendingCategory}</span>?
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setPendingCategory(null)}
                disabled={submitting}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmChange}
                disabled={submitting}
                className="flex-1 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white text-sm font-medium transition-colors"
              >
                {submitting ? "Updating…" : "Confirm"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Toast ────────────────────────────────────────────────────────────────────

function Toast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDismiss, 3000);
    return () => clearTimeout(t);
  }, [onDismiss]);

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100%-2rem)]">
      <div className="flex items-center gap-2.5 bg-gray-900 text-white text-sm font-medium px-4 py-3 rounded-2xl shadow-xl">
        <svg className="w-4 h-4 text-green-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
        {message}
      </div>
    </div>
  );
}

// ─── Collapsible Overview ─────────────────────────────────────────────────────

function CallButton({ phone }: { phone: string | null }) {
  if (!phone) {
    return (
      <span className="text-xs text-red-400">Phone not available</span>
    );
  }
  return (
    <a
      href={`tel:${phone}`}
      className="flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 transition-colors"
    >
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 8V5z" />
      </svg>
      Call
    </a>
  );
}

function CollapsibleOverview({
  req,
  assignedUser,
  createdByUser,
  userId,
  userRole,
  onStatusChange,
  onReassign,
  onReopen,
  onSuggestProducts,
}: {
  req: Requirement;
  assignedUser: AssignedUser | null;
  createdByUser: CreatedByUser | null;
  userId: number;
  userRole: string;
  onStatusChange: (newStatus: string) => void;
  onReassign: () => void;
  onReopen: () => void;
  onSuggestProducts: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);

  // Show reassign button only if:
  // - current user is the assignee
  // - current user's role is bijnisBuyer
  // - requirement status is OPEN or IN_PROCESS
  const canReassign =
    req.assigned_to_user_id === userId &&
    userRole === "bijnisBuyer" &&
    (req.status === "OPEN" || req.status === "IN_PROCESS");

  // Show reopen button only if:
  // - current user is the creator
  // - requirement status is INCOMPLETE, CANNOT_BE_DONE, or AUTO_CLOSED
  const canReopen =
    req.created_by === userId &&
    ["INCOMPLETE", "CANNOT_BE_DONE", "AUTO_CLOSED"].includes(req.status);

  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
      {/* Header row — always visible, clickable */}
      <button
        onClick={() => setIsOpen((v) => !v)}
        className="w-full px-4 pt-4 pb-3 flex items-center justify-between"
      >
        <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Overview</h2>
        <svg
          className={`w-4 h-4 text-gray-400 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* Always-visible summary: type badge + deadline */}
      <div className="px-4 pb-1 flex items-center gap-3 flex-wrap">
        <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${TYPE_COLORS[req.type] ?? "bg-gray-100 text-gray-600"}`}>
          {TYPE_LABELS[req.type] ?? req.type}
        </span>
        <DeadlineBadge expiry={req.expiry_date} />
      </div>

      {/* Status update actions + Reopen */}
      <div className="px-4 pb-4 flex flex-col gap-2">
        {(req.cdl_user_id || req.status === "PENDING_CDL_REVIEW") && (
          <p className="text-sm text-gray-600">
            <span className="text-gray-400">CDL: </span>
            <span className="font-medium text-gray-800">{req.cdl_name ?? (req.cdl_user_id ? `User ${req.cdl_user_id}` : "Unallocated")}</span>
          </p>
        )}
        <StatusUpdater req={req} userId={userId} onStatusChange={onStatusChange} onSuggestProducts={onSuggestProducts} />
        {canReopen && (
          <button
            onClick={onReopen}
            className="self-start px-3 py-1.5 rounded-xl text-xs font-semibold bg-green-600 hover:bg-green-700 text-white active:bg-green-800 transition-colors"
          >
            Re-Open
          </button>
        )}
      </div>

      {/* Expandable details */}
      {isOpen && (
        <div className="border-t border-gray-100 px-4 py-4 flex flex-col gap-4">

          {/* "By me" context: show assignee info + call CTA */}
          {req.created_by === userId && req.assigned_to_user_id && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-gray-400">Assigned to</span>
                <span className="text-sm font-medium text-gray-800">
                  {assignedUser ? assignedUser.name : `User ${req.assigned_to_user_id}`}
                </span>
                <CallButton phone={assignedUser?.phone ?? null} />
              </div>
              {req.assigned_date && (
                <Row label="Assigned on" value={formatDate(req.assigned_date)} />
              )}
            </div>
          )}

          {/* "For me" context: assignee + creator side by side */}
          {(req.assigned_to_user_id === userId || req.cdl_user_id === userId) && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3">
              {req.assigned_to_user_id && <div className="flex flex-col gap-1">
                <span className="text-xs text-gray-400">Assigned to</span>
                <span className="text-sm font-medium text-gray-800">
                  {assignedUser ? assignedUser.name : `User ${req.assigned_to_user_id}`}
                </span>
                {req.assigned_date && (
                  <span className="text-xs text-gray-500">{formatDate(req.assigned_date)}</span>
                )}
                {canReassign && (
                  <button
                    onClick={onReassign}
                    className="self-start flex items-center gap-1.5 text-xs font-medium text-green-600 hover:text-green-700 transition-colors mt-0.5"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16 17l5-5-5-5M2 12h19" />
                    </svg>
                    Change assignee
                  </button>
                )}
              </div>}
              {createdByUser && (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-gray-400">Created by</span>
                  <span className="text-sm font-medium text-gray-800">{createdByUser.name}</span>
                  {createdByUser.darkstore_name && (
                    <span className="text-xs text-gray-500">{createdByUser.darkstore_name}</span>
                  )}
                  <CallButton phone={createdByUser.phone} />
                </div>
              )}
            </div>
          )}

          {/* Created / Updated */}
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Row label="Created"      value={formatDate(req.created_at)} />
            <Row label="Last updated" value={formatDate(req.updated_at)} />
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Attachment Carousel ──────────────────────────────────────────────────────

function AttachmentCarousel({ attachments, startIndex, onClose }: {
  attachments: Attachment[];
  startIndex: number;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState(startIndex);
  const touchStartX = useRef<number | null>(null);

  // Close on Escape
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft")  setCurrent((c) => Math.max(0, c - 1));
      if (e.key === "ArrowRight") setCurrent((c) => Math.min(attachments.length - 1, c + 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [attachments.length, onClose]);

  const att = attachments[current];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/90 flex flex-col"
      onTouchStart={(e) => { touchStartX.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchStartX.current;
        if (dx > 50)  setCurrent((c) => Math.max(0, c - 1));
        if (dx < -50) setCurrent((c) => Math.min(attachments.length - 1, c + 1));
        touchStartX.current = null;
      }}
    >
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 py-3 shrink-0">
        <span className="text-white/60 text-sm truncate max-w-[70%]">{att.file_name}</span>
        <div className="flex items-center gap-3">
          <a
            href={att.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-white/60 hover:text-white transition-colors"
            aria-label="Open original"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
            </svg>
          </a>
          <button onClick={onClose} className="text-white/60 hover:text-white transition-colors" aria-label="Close">
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Image / file area */}
      <div className="flex-1 flex items-center justify-center px-4 min-h-0 relative">
        {/* Prev */}
        {current > 0 && (
          <button
            onClick={() => setCurrent((c) => c - 1)}
            className="absolute left-2 z-10 bg-black/40 hover:bg-black/60 text-white rounded-full p-2 transition-colors"
            aria-label="Previous"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}

        {isImageUrl(att.url) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={att.url}
            alt={att.file_name}
            className="max-h-full max-w-full object-contain rounded-lg select-none"
            draggable={false}
          />
        ) : (
          <div className="flex flex-col items-center gap-4">
            <svg className="w-16 h-16 text-white/30" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
            </svg>
            <p className="text-white/60 text-sm">{att.file_name}</p>
            <a
              href={att.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-green-400 text-sm underline"
            >
              Open file
            </a>
          </div>
        )}

        {/* Next */}
        {current < attachments.length - 1 && (
          <button
            onClick={() => setCurrent((c) => c + 1)}
            className="absolute right-2 z-10 bg-black/40 hover:bg-black/60 text-white rounded-full p-2 transition-colors"
            aria-label="Next"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}
      </div>

      {/* Dot indicators + counter */}
      {attachments.length > 1 && (
        <div className="flex items-center justify-center gap-1.5 py-4 shrink-0">
          {attachments.map((_, i) => (
            <button
              key={i}
              onClick={() => setCurrent(i)}
              className={`rounded-full transition-all ${
                i === current ? "w-4 h-2 bg-white" : "w-2 h-2 bg-white/30"
              }`}
              aria-label={`Go to ${i + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AttachmentsSection({ attachments }: { attachments: Attachment[] }) {
  const [carouselIndex, setCarouselIndex] = useState<number | null>(null);

  return (
    <>
      <Section title={`Attachments (${attachments.length})`}>
        <div className="grid grid-cols-3 gap-2">
          {attachments.map((att, i) => (
            <button
              key={i}
              onClick={() => setCarouselIndex(i)}
              className="aspect-square rounded-xl overflow-hidden bg-gray-100 border border-gray-200 hover:opacity-90 active:opacity-75 transition-opacity relative"
              aria-label={att.file_name}
            >
              {isImageUrl(att.url) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={att.url}
                  alt={att.file_name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-1 p-2">
                  <svg className="w-6 h-6 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                  </svg>
                  <span className="text-[10px] text-gray-500 text-center truncate w-full px-1">{att.file_name}</span>
                </div>
              )}
            </button>
          ))}
        </div>
      </Section>

      {carouselIndex !== null && (
        <AttachmentCarousel
          attachments={attachments}
          startIndex={carouselIndex}
          onClose={() => setCarouselIndex(null)}
        />
      )}
    </>
  );
}

// ─── Chat ─────────────────────────────────────────────────────────────────────

const CHAT_MAX_FILES      = 3;
const CHAT_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const CHAT_ALLOWED_MIME   = [
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "application/pdf",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
];

async function compressChatImage(file: File): Promise<File> {
  const MAX_PX    = 800;
  const MAX_BYTES = 400 * 1024;
  const QUALITY   = 0.65;
  if (file.size <= MAX_BYTES) return file;
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;
      if (width > MAX_PX || height > MAX_PX) {
        if (width >= height) { height = Math.round((height * MAX_PX) / width); width = MAX_PX; }
        else                 { width  = Math.round((width  * MAX_PX) / height); height = MAX_PX; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size >= file.size) { resolve(file); return; }
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" }));
        },
        "image/jpeg", QUALITY
      );
    };
    img.src = objectUrl;
  });
}

function getFileTypeLabel(url: string): string {
  if (/\.pdf(\?|$)/i.test(url))        return "PDF";
  if (/\.(xlsx|xls)(\?|$)/i.test(url)) return "EXCEL";
  if (/\.csv(\?|$)/i.test(url))        return "CSV";
  return "FILE";
}

function getChatFileName(url: string): string {
  try {
    const path    = decodeURIComponent(url.split("?")[0]);
    const segment = path.split("/").pop() ?? "file";
    return segment.replace(/^\d+-/, "");
  } catch {
    return "file";
  }
}

function ImageLightbox({ url, onClose }: { url: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  const lastDistRef       = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function onTouchMove(e: React.TouchEvent) {
    if (e.touches.length !== 2) return;
    const dx   = e.touches[0].clientX - e.touches[1].clientX;
    const dy   = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (lastDistRef.current !== null) {
      setScale((s) => Math.min(Math.max(s * (dist / lastDistRef.current!), 1), 4));
    }
    lastDistRef.current = dist;
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col" onClick={onClose}>
      <div className="flex justify-between items-center px-4 py-3 shrink-0">
        <span className="text-white/50 text-xs">Pinch to zoom</span>
        <button
          onClick={onClose}
          className="text-white p-2 rounded-full bg-white/10 hover:bg-white/20"
          aria-label="Close"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div
        className="flex-1 flex items-center justify-center overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={() => { lastDistRef.current = null; }}
        onTouchMove={onTouchMove}
        onTouchEnd={() => { lastDistRef.current = null; }}
      >
        <img
          src={url}
          alt="Full preview"
          draggable={false}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: "center",
            transition: "transform 0.05s ease-out",
            maxWidth: "100%",
            maxHeight: "100%",
            objectFit: "contain",
          }}
        />
      </div>
    </div>
  );
}

function FileDownloadSheet({ url, onClose }: { url: string; onClose: () => void }) {
  const fileName = getChatFileName(url);
  const label    = getFileTypeLabel(url);

  function handleDownload() {
    const a = document.createElement("a");
    a.href = url; a.download = fileName; a.target = "_blank"; a.rel = "noopener noreferrer";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white rounded-t-2xl px-5 pt-5 pb-8 flex flex-col gap-3 shadow-xl">
        <div className="flex items-center gap-3 pb-1">
          <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
            </svg>
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{label} File</span>
            <span className="text-sm text-gray-900 truncate">{fileName}</span>
          </div>
        </div>
        <button
          onClick={handleDownload}
          className="w-full bg-blue-600 hover:bg-blue-700 text-white rounded-xl py-3 text-sm font-medium transition-colors"
        >
          Download
        </button>
        <button onClick={onClose} className="w-full text-gray-500 text-sm py-1">Cancel</button>
      </div>
    </div>
  );
}

function ChatAttachment({ url, isMine }: { url: string; isMine: boolean }) {
  const [lightboxOpen, setLightboxOpen]           = useState(false);
  const [downloadSheetOpen, setDownloadSheetOpen] = useState(false);

  if (isImageUrl(url)) {
    return (
      <>
        <button type="button" onClick={() => setLightboxOpen(true)} className="block overflow-hidden rounded-xl focus:outline-none">
          <img src={url} alt="attachment" className="max-w-[200px] max-h-[200px] w-full object-cover rounded-xl" />
        </button>
        {lightboxOpen && <ImageLightbox url={url} onClose={() => setLightboxOpen(false)} />}
      </>
    );
  }

  const label    = getFileTypeLabel(url);
  const fileName = getChatFileName(url);

  return (
    <>
      <button
        type="button"
        onClick={() => setDownloadSheetOpen(true)}
        className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors ${
          isMine ? "bg-green-700/60 hover:bg-green-700/80" : "bg-gray-200 hover:bg-gray-300"
        }`}
      >
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${isMine ? "bg-green-800/40" : "bg-white"}`}>
          <svg className={`w-4 h-4 ${isMine ? "text-white" : "text-gray-500"}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
          </svg>
        </div>
        <div className="flex flex-col min-w-0">
          <span className={`text-[11px] font-semibold uppercase tracking-wide ${isMine ? "text-green-100" : "text-gray-500"}`}>{label}</span>
          <span className={`text-xs truncate max-w-[130px] ${isMine ? "text-white" : "text-gray-800"}`}>{fileName}</span>
        </div>
      </button>
      {downloadSheetOpen && <FileDownloadSheet url={url} onClose={() => setDownloadSheetOpen(false)} />}
    </>
  );
}

function ChatBubble({ entry, isMine }: { entry: CommentEntry; isMine: boolean }) {
  const timeStr = formatDateTime(entry.date);

  if (entry.isSystemUpdate) {
    return (
      <div className="self-center flex flex-col items-center gap-0.5 max-w-[90%]">
        <div className="px-3 py-1.5 rounded-full bg-gray-100 border border-gray-200 text-xs text-gray-500 text-center leading-snug">
          {entry.comment}
        </div>
        {timeStr && (
          <span className="text-[10px] text-gray-400">{timeStr}</span>
        )}
      </div>
    );
  }

  const hasAttachments = entry.attachments && entry.attachments.length > 0;
  const hasText        = !!entry.comment;

  return (
    <div className={`flex flex-col gap-1 max-w-[80%] ${isMine ? "self-end items-end" : "self-start items-start"}`}>
      {!isMine && (
        <span className="text-xs text-gray-400 px-1">{entry.name}</span>
      )}
      {hasAttachments && (
        <div className="flex flex-col gap-1.5">
          {entry.attachments!.map((url, idx) => (
            <ChatAttachment key={idx} url={url} isMine={isMine} />
          ))}
        </div>
      )}
      {hasText && (
        <div
          className={`px-3.5 py-2.5 rounded-2xl text-sm leading-snug ${
            isMine
              ? "bg-green-600 text-white rounded-br-sm"
              : "bg-gray-100 text-gray-900 rounded-bl-sm"
          }`}
        >
          {entry.comment}
        </div>
      )}
      {timeStr && (
        <span className="text-[10px] text-gray-400 px-1">{timeStr}</span>
      )}
    </div>
  );
}

function ChatBox({
  comments,
  userId,
  userName,
  requirementId,
  onNewComment,
}: {
  comments: CommentEntry[];
  userId: number;
  userName: string;
  requirementId: string;
  onNewComment: (entry: CommentEntry) => void;
}) {
  const [text, setText]                   = useState("");
  const [sending, setSending]             = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadStatus, setUploadStatus]   = useState("");
  const [fileError, setFileError]         = useState("");
  const bottomRef    = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrls  = useRef<Map<File, string>>(new Map());

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [comments]);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => { urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, []);

  function getPreview(file: File): string {
    if (!previewUrls.current.has(file)) {
      previewUrls.current.set(file, URL.createObjectURL(file));
    }
    return previewUrls.current.get(file)!;
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const incoming = Array.from(e.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setFileError("");
    const slots = CHAT_MAX_FILES - selectedFiles.length;
    if (slots <= 0) { setFileError(`Max ${CHAT_MAX_FILES} attachments per message`); return; }
    const toAdd: File[] = [];
    for (const file of incoming.slice(0, slots)) {
      if (!CHAT_ALLOWED_MIME.includes(file.type)) {
        setFileError("Unsupported file type. Allowed: images, PDF, Excel, CSV");
        continue;
      }
      if (file.size > CHAT_MAX_FILE_BYTES) {
        setFileError(`"${file.name}" exceeds the 5 MB limit`);
        continue;
      }
      toAdd.push(file);
    }
    if (toAdd.length) setSelectedFiles((prev) => [...prev, ...toAdd]);
  }

  function removeFile(idx: number) {
    setSelectedFiles((prev) => {
      const file = prev[idx];
      if (previewUrls.current.has(file)) {
        URL.revokeObjectURL(previewUrls.current.get(file)!);
        previewUrls.current.delete(file);
      }
      return prev.filter((_, i) => i !== idx);
    });
    setFileError("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const hasText  = text.trim().length > 0;
    const hasFiles = selectedFiles.length > 0;
    if ((!hasText && !hasFiles) || sending) return;
    setSending(true);
    setFileError("");
    try {
      let attachmentUrls: string[] = [];
      if (hasFiles) {
        for (let i = 0; i < selectedFiles.length; i++) {
          setUploadStatus(`Uploading ${i + 1} of ${selectedFiles.length}…`);
          const raw  = selectedFiles[i];
          const file = raw.type.startsWith("image/") ? await compressChatImage(raw) : raw;
          const fd   = new FormData();
          fd.append("file", file);
          fd.append("userId", String(userId));
          const res = await fetch("/api/upload/chat", { method: "POST", body: fd });
          if (!res.ok) throw new Error("Upload failed");
          const { url } = await res.json();
          attachmentUrls.push(url);
        }
      }
      setUploadStatus("Sending…");
      const payload: Record<string, unknown> = { userId, name: userName, comment: text.trim() };
      if (attachmentUrls.length) payload.attachments = attachmentUrls;
      const res = await fetch(`/api/requirements/${requirementId}/comment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("Failed to send");
      const json = await res.json();
      onNewComment(json.data);
      setText("");
      selectedFiles.forEach((f) => {
        if (previewUrls.current.has(f)) {
          URL.revokeObjectURL(previewUrls.current.get(f)!);
          previewUrls.current.delete(f);
        }
      });
      setSelectedFiles([]);
    } catch {
      setFileError("Failed to send. Please try again.");
    } finally {
      setSending(false);
      setUploadStatus("");
    }
  }

  const canSend = (text.trim().length > 0 || selectedFiles.length > 0) && !sending;

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-3">
        {comments.length === 0 ? (
          <p className="text-xs text-gray-400 text-center py-8">No comments yet. Start the conversation!</p>
        ) : (
          comments.map((c, i) => (
            <ChatBubble key={i} entry={c} isMine={c.userId === userId} />
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Pending attachment previews */}
      {selectedFiles.length > 0 && (
        <div className="border-t border-gray-100 px-3 pt-2.5 pb-1 flex gap-2 flex-wrap">
          {selectedFiles.map((file, idx) => (
            <div key={idx} className="relative">
              {file.type.startsWith("image/") ? (
                <img
                  src={getPreview(file)}
                  alt={file.name}
                  className="w-16 h-16 object-cover rounded-xl border border-gray-200"
                />
              ) : (
                <div className="w-16 h-16 rounded-xl border border-gray-200 bg-gray-50 flex flex-col items-center justify-center gap-0.5 px-1">
                  <svg className="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                  </svg>
                  <span className="text-[9px] text-gray-500 text-center leading-tight">
                    {file.name.split(".").pop()?.toUpperCase()}
                  </span>
                </div>
              )}
              <button
                type="button"
                onClick={() => removeFile(idx)}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-gray-700 text-white flex items-center justify-center shadow"
                aria-label="Remove"
              >
                <svg className="w-2.5 h-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Upload status / error */}
      {(uploadStatus || fileError) && (
        <div className="px-3 py-1">
          {uploadStatus && <p className="text-xs text-gray-400">{uploadStatus}</p>}
          {fileError    && <p className="text-xs text-red-500">{fileError}</p>}
        </div>
      )}

      {/* Input toolbar */}
      <form
        onSubmit={submit}
        className="border-t border-gray-100 px-3 py-2.5 flex items-center gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending || selectedFiles.length >= CHAT_MAX_FILES}
          className="shrink-0 text-gray-400 hover:text-gray-600 disabled:text-gray-200 transition-colors"
          aria-label="Attach file"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13" />
          </svg>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.xlsx,.xls,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          className="hidden"
          onChange={handleFileChange}
        />
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(e as unknown as React.FormEvent); }
          }}
          placeholder="Type a comment…"
          rows={1}
          className="flex-1 resize-none text-sm bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-green-500 max-h-28 overflow-y-auto"
          style={{ fieldSizing: "content" } as React.CSSProperties}
        />
        <button
          type="submit"
          disabled={!canSend}
          className="shrink-0 bg-green-600 hover:bg-green-700 disabled:bg-green-300 text-white rounded-xl px-3.5 py-2 transition-colors"
          aria-label="Send"
        >
          {sending ? (
            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
            </svg>
          )}
        </button>
      </form>
    </div>
  );
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function SkeletonBlock({ className }: { className: string }) {
  return <div className={`bg-gray-200 rounded animate-pulse ${className}`} />;
}

function DetailSkeleton() {
  return (
    <main className="min-h-screen bg-gray-50 flex flex-col max-w-md mx-auto">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-4 py-4 sticky top-0 z-10 flex items-center gap-3">
        <div className="w-7 h-7 rounded-lg bg-gray-200 animate-pulse shrink-0" />
        <div className="flex-1 flex flex-col gap-1.5">
          <SkeletonBlock className="h-3 w-16" />
          <SkeletonBlock className="h-5 w-40" />
        </div>
        <div className="h-6 w-16 rounded-full bg-gray-200 animate-pulse shrink-0" />
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 py-2 sticky top-[73px] z-10 flex gap-1">
        <div className="flex-1 h-8 rounded-xl bg-gray-100 animate-pulse" />
        <div className="flex-1 h-8 rounded-xl bg-gray-200 animate-pulse" />
      </div>

      {/* Body */}
      <div className="flex-1 px-4 py-5 flex flex-col gap-4 pb-8">
        {/* Overview card */}
        <div className="bg-white rounded-2xl border border-gray-200 p-4 flex flex-col gap-3 shadow-sm">
          <div className="flex items-center justify-between">
            <SkeletonBlock className="h-3.5 w-16" />
            <SkeletonBlock className="h-4 w-4 rounded" />
          </div>
          <div className="flex gap-2">
            <SkeletonBlock className="h-6 w-20 rounded-full" />
            <SkeletonBlock className="h-6 w-28 rounded-full" />
          </div>
        </div>

        {/* Label & Category card */}
        <div className="bg-white rounded-2xl border border-gray-200 p-4 flex flex-col gap-3 shadow-sm">
          <SkeletonBlock className="h-3.5 w-28" />
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex flex-col gap-1">
                <SkeletonBlock className="h-3 w-16" />
                <SkeletonBlock className="h-4 w-24" />
              </div>
            ))}
          </div>
        </div>

        {/* Products card */}
        <div className="bg-white rounded-2xl border border-gray-200 p-4 flex flex-col gap-3 shadow-sm">
          <SkeletonBlock className="h-3.5 w-20" />
          {[1, 2].map((i) => (
            <div key={i} className="bg-gray-50 rounded-xl px-3 py-2.5 flex flex-col gap-1.5">
              <SkeletonBlock className="h-4 w-36" />
              <SkeletonBlock className="h-3 w-20" />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

function DetailContent() {
  const { id }       = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const router       = useRouter();

  // Fall back to localStorage so push notification deep links work from PWA home screen
  const userIdParam = searchParams.get("userId");
  const userId = userIdParam
    ? Number(userIdParam)
    : Number(
        typeof window !== "undefined"
          ? (localStorage.getItem("reqflow_userId") ?? 0)
          : 0
      );

  const [req, setReq]                             = useState<Requirement | null>(null);
  const [statusUpdates, setStatusUpdates]         = useState<StatusUpdateEntry[]>([]);
  const [userName, setUserName]                   = useState<string>("");
  const [userRole, setUserRole]                   = useState<string>("");
  const [isCDL, setIsCDL] = useState(false);
  const [canEditReview, setCanEditReview] = useState(false);
  const [assignedUser, setAssignedUser]           = useState<AssignedUser | null>(null);
  const [createdByUser, setCreatedByUser]         = useState<CreatedByUser | null>(null);
  const [loading, setLoading]           = useState(true);
  const [error, setError]               = useState<string | null>(null);
  const openChat = searchParams.get("openChat") === "true";
  const [activeTab, setActiveTab]       = useState<"requirement" | "chat">(openChat ? "chat" : "requirement");
  const [showReassignSheet, setShowReassignSheet] = useState(false);
  const [showCategorySheet, setShowCategorySheet] = useState(false);
  const [showReopenSheet, setShowReopenSheet]     = useState(false);
  const [toast, setToast]               = useState<string | null>(null);

  const fetchReq = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [reqRes, userRes] = await Promise.all([
        fetch(`/api/requirements/${id}`),
        userId ? fetch(`/api/user?userId=${userId}`) : Promise.resolve(null),
      ]);

      if (!reqRes.ok) { setError("Requirement not found."); return; }
      const reqJson = await reqRes.json();
      const reqData: Requirement = reqJson.data;
      setReq(reqData);
      setStatusUpdates(reqJson.status_updates ?? []);

      let currentUserData: { name: string; role: string; isCDL: boolean; phone: string | null; darkstore_name: string | null } | null = null;
      if (userRes?.ok) {
        const userJson = await userRes.json();
        currentUserData = userJson.data ?? null;
        setUserName(currentUserData?.name ?? `User ${userId}`);
        setUserRole(currentUserData?.role ?? "");
        setIsCDL(currentUserData?.role === "bijnisBuyer" && currentUserData?.isCDL === true);
      } else {
        setUserName(`User ${userId}`);
        setUserRole("");
        setIsCDL(false);
      }

      // Fetch assignee details (shown to creator — "by me" context)
      if (reqData.assigned_to_user_id) {
        if (reqData.assigned_to_user_id === userId && currentUserData) {
          // Assigned to self — reuse already-fetched data
          setAssignedUser({ name: currentUserData.name, role: currentUserData.role, phone: currentUserData.phone });
        } else {
          try {
            const assigneeRes = await fetch(`/api/user?userId=${reqData.assigned_to_user_id}`);
            if (assigneeRes.ok) {
              const assigneeJson = await assigneeRes.json();
              if (assigneeJson.data) {
                setAssignedUser({ name: assigneeJson.data.name, role: assigneeJson.data.role, phone: assigneeJson.data.phone ?? null });
              }
            }
          } catch {
            // non-fatal — falls back to "User <id>"
          }
        }
      }

      // Fetch creator details (shown to assignee — "for me" context)
      if (reqData.created_by && reqData.created_by !== userId) {
        try {
          const creatorRes = await fetch(`/api/user?userId=${reqData.created_by}`);
          if (creatorRes.ok) {
            const creatorJson = await creatorRes.json();
            if (creatorJson.data) {
              setCreatedByUser({
                name: creatorJson.data.name,
                phone: creatorJson.data.phone ?? null,
                darkstore_name: creatorJson.data.darkstore_name ?? null,
              });
            }
          }
        } catch {
          // non-fatal
        }
      } else if (reqData.created_by === userId && currentUserData) {
        // Created by self — reuse already-fetched data
        setCreatedByUser({
          name: currentUserData.name,
          phone: currentUserData.phone,
          darkstore_name: currentUserData.darkstore_name,
        });
      }
    } catch {
      setError("Failed to load requirement.");
    } finally {
      setLoading(false);
    }
  }, [id, userId]);

  useEffect(() => { fetchReq(); }, [fetchReq]);

  function handleNewComment(entry: CommentEntry) {
    setReq((prev) => prev ? { ...prev, comment_log: [...prev.comment_log, entry] } : prev);
  }

  function handleStatusChange(newStatus: string) {
    setReq((prev) => prev ? { ...prev, status: newStatus } : prev);
  }

  function handleReassignSuccess(newAssigneeId: number, newAssigneeName: string) {
    setShowReassignSheet(false);
    setReq((prev) =>
      prev ? { ...prev, assigned_to_user_id: newAssigneeId } : prev
    );
    setAssignedUser({ name: newAssigneeName, role: "bijnisBuyer", phone: null });
    setToast(`Reassigned to ${newAssigneeName}`);
  }

  function handleCategoryChange(newCategory: string) {
    setShowCategorySheet(false);
    setReq((prev) =>
      prev ? { ...prev, category_name: newCategory } : prev
    );
    // Add a synthetic status update so the change shows in chat immediately
    setStatusUpdates((prev) => [
      ...prev,
      {
        id: typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : String(Date.now()),
        change_type: "CATEGORY_CHANGE",
        message: `Category changed to "${newCategory}"`,
        changed_at: new Date().toISOString(),
      },
    ]);
    setToast(`Category changed to ${newCategory}`);
  }

  function handleReopenSuccess(newId: string) {
    setShowReopenSheet(false);
    setToast("Requirement Re-Opened");
    router.push(`/requirements/${newId}?userId=${userId}`);
  }

  if (loading) {
    return <DetailSkeleton />;
  }

  if (error || !req) {
    return (
      <div className="min-h-screen bg-gray-50 max-w-md mx-auto flex flex-col items-center justify-center gap-3 px-4">
        <p className="text-gray-500 text-sm">{error ?? "Something went wrong."}</p>
        <button onClick={() => router.back()} className="text-green-600 text-sm font-medium">← Go back</button>
      </div>
    );
  }

  const title    = req.label_name ?? req.category_name ?? "Untitled";
  const requiresCDLReview = ["NEW_LABEL", "NEW_VARIETY"].includes(req.type);
  const reviewEditMode = isCDL && requiresCDLReview && req.status === "PENDING_CDL_REVIEW" && (req.cdl_user_id === userId || canEditReview);
  const tabParam = searchParams.get("tab");
  const filterParam = searchParams.get("filter");
  const backUrl  = searchParams.get("from") === "cdl" ? `/cdl?userId=${userId}` : `/?userId=${userId}${tabParam ? `&tab=${tabParam}` : ""}${filterParam ? `&filter=${encodeURIComponent(filterParam)}` : ""}`;
  const comments = mergeWithStatusUpdates(flattenComments(req.comment_log), statusUpdates);

  // Red dot: last real (non-system) comment is from someone other than the current user
  const lastRealComment = [...comments].reverse().find((c) => !c.isSystemUpdate);
  const hasUnread       = !!lastRealComment && lastRealComment.userId !== userId;

  return (
    <main className="min-h-screen bg-gray-50 flex flex-col max-w-md mx-auto">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-4 py-4 sticky top-0 z-10 flex items-center gap-3">
        <button
          onClick={() => router.push(backUrl)}
          className="text-gray-500 hover:text-gray-800 transition-colors -ml-1 p-1"
          aria-label="Back"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-xs text-gray-400 leading-none mb-0.5">{TYPE_LABELS[req.type] ?? req.type}</p>
          <h1 className="text-base font-bold text-gray-900 truncate">{title}</h1>
        </div>
        <span className={`shrink-0 text-xs font-medium px-2.5 py-1 rounded-full ${STATUS_COLORS[req.status] ?? "bg-gray-100 text-gray-600"}`}>
          {req.status.replace(/_/g, " ")}
        </span>
        {req.parent_requirement_id && (
          <span className="shrink-0 text-xs font-medium px-2.5 py-1 rounded-full bg-orange-100 text-orange-700">
            Re-Opened
          </span>
        )}
        {req.is_generic && (
          <span className="shrink-0 text-xs font-medium px-2.5 py-1 rounded-full bg-violet-100 text-violet-700">
            Generic
          </span>
        )}
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 py-2 sticky top-[73px] z-10 flex gap-1">
        <button
          onClick={() => setActiveTab("requirement")}
          className={`flex-1 py-1.5 rounded-xl text-sm font-medium transition-colors ${
            activeTab === "requirement"
              ? "bg-gray-100 text-gray-900"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          Requirement
        </button>
        <button
          onClick={() => setActiveTab("chat")}
          className={`flex-1 py-1.5 rounded-xl text-sm font-medium transition-colors flex items-center justify-center gap-1.5 ${
            activeTab === "chat"
              ? "bg-gray-100 text-gray-900"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          Chat
          {comments.length > 0 && (
            <span className="bg-gray-200 text-gray-600 text-xs font-semibold px-1.5 py-0.5 rounded-full leading-none">
              {comments.length}
            </span>
          )}
          {hasUnread && activeTab !== "chat" && (
            <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" aria-label="Unread messages" />
          )}
        </button>
      </div>

      {/* Body */}
      {activeTab === "requirement" ? (
        <div className="flex-1 px-4 py-5 flex flex-col gap-4 pb-24">
          {req.status === "PENDING_CDL_REVIEW" && !reviewEditMode && (
            <div className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-800">
              Awaiting CDL review.{!req.cdl_user_id && " No CDL is currently allocated; the routing mapping needs to be completed."}
            </div>
          )}
          {req.status === "CDL_REJECTED" && (
            <div className="rounded-2xl bg-red-50 p-4 text-sm text-red-800">
              <p className="font-semibold">Rejected by CDL</p><p className="mt-1 whitespace-pre-wrap">{req.cdl_rejection_reason}</p>
            </div>
          )}
          {isCDL && requiresCDLReview && req.status === "PENDING_CDL_REVIEW" && <CDLReview key={req.updated_at} requirement={req} userId={userId} creatorName={createdByUser?.name ?? `User ${req.created_by}`} creatorPhone={createdByUser?.phone ?? null} onComplete={fetchReq} onEditingChange={setCanEditReview} />}

          {!reviewEditMode && <>
          {/* Collapsible Overview */}
          <CollapsibleOverview
            req={req}
            assignedUser={assignedUser}
            createdByUser={createdByUser}
            userId={userId}
            userRole={userRole}
            onStatusChange={handleStatusChange}
            onReassign={() => setShowReassignSheet(true)}
            onReopen={() => setShowReopenSheet(true)}
            onSuggestProducts={() => router.push(`/requirements/${req.id}/suggest-products?userId=${userId}`)}
          />

          {/* Label & Category */}
          <Section title="Label & Category">
            <div className="grid grid-cols-2 gap-x-4 gap-y-3">
              {req.label_name && (
                <Row
                  label="Label name"
                  value={
                    <span>
                      {req.label_name}
                      {req.label_id && (
                        <span className="text-gray-400 font-normal ml-1">({req.label_id})</span>
                      )}
                    </span>
                  }
                />
              )}
              {req.is_generic && <Row label="Requirement" value="Generic" />}
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-gray-400">Category</span>
                  {userRole === "bijnisBuyer" && !["DRAFT", "PENDING_CDL_REVIEW", "CDL_REJECTED"].includes(req.status) && (
                    <button
                      onClick={() => setShowCategorySheet(true)}
                      className="text-gray-300 hover:text-green-600 transition-colors"
                      aria-label="Edit category"
                    >
                      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.25 2.25 0 113.536 3.536L6.75 21H3.75v-3L16.732 5.232z" />
                      </svg>
                    </button>
                  )}
                </div>
                <span className="text-sm font-medium text-gray-800">{req.category_name ?? "—"}</span>
              </div>
              {req.qty_required && <Row label="Qty required" value={req.qty_required} />}
              {req.expected_price != null && (
                <Row label="Exp Price" value={`₹${req.expected_price}`} />
              )}
            </div>
          </Section>

          {/* Original Notes & Remarks */}
          {(req.notes || req.remarks) && (
            <Section title="Notes & Remarks">
              <div className="flex flex-col gap-3">
                {req.notes && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Original Notes</span>
                    <p className="text-sm text-gray-700 leading-relaxed">{req.notes}</p>
                  </div>
                )}
                {req.remarks && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">Remarks</span>
                    <p className="text-sm text-gray-700 leading-relaxed">{req.remarks}</p>
                  </div>
                )}
              </div>
            </Section>
          )}

          {/* Products */}
          {req.requirement_products.length > 0 && (
            <Section title={`Products (${req.requirement_products.length})`}>
              <ul className="flex flex-col gap-2">
                {req.requirement_products.map((p, i) => (
                  <li key={p.id} className="bg-gray-50 rounded-xl px-3 py-2.5 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-gray-800">{p.product_name}</span>
                      {req.requirement_products.length > 1 && (
                        <span className="text-xs text-gray-400">#{i + 1}</span>
                      )}
                    </div>
                    {p.product_id && <span className="text-xs text-gray-400">ID: {p.product_id}</span>}
                    {p.notes      && <span className="text-xs text-gray-600 mt-0.5">{p.notes}</span>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {/* Attachments */}
          {req.attachments.length > 0 && (
            <AttachmentsSection attachments={req.attachments} />
          )}

          {/* Suggested Products */}
          {req.mapped_products && req.mapped_products.length > 0 && (
            <Section title={`Suggested Products (${req.mapped_products.length})`}>
              <div className="grid grid-cols-2 gap-3">
                {req.mapped_products.map((p) => (
                  <div
                    key={p.id}
                    className="bg-white rounded-2xl border border-gray-200 p-3 flex flex-col gap-2 cursor-pointer hover:shadow-md transition-shadow"
                    onClick={() => window.open(`https://traderapp.bijnis.com/pdp/?v=${p.variantid}&cs=1`, '_blank', 'noopener,noreferrer')}
                  >
                    <div className="aspect-square rounded-xl overflow-hidden bg-gray-100">
                      {p.image_url ? (
                        <img
                          src={p.image_url}
                          alt={p.productname ?? "Product"}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-gray-300 text-xs">No image</div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <p className="text-sm font-semibold text-gray-900 leading-snug line-clamp-2">{p.productname ?? "—"}</p>
                      {p.colorname && <p className="text-xs text-gray-500">{p.colorname}</p>}
                      {p.landingprice != null && (
                        <span className="text-sm font-bold text-gray-900">₹{p.landingprice.toFixed(2)}</span>
                      )}
                      {p.availablestock && (
                        <span className="self-start text-xs font-semibold text-white bg-green-600 px-2 py-0.5 rounded-full">{p.availablestock}</span>
                      )}
                      <p className="text-xs text-gray-500">
                        {getTradingWindowText(p.stock_blocking_live_on)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}

          </>}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 px-4 py-4">
          <ChatBox
            comments={comments}
            userId={userId}
            userName={userName}
            requirementId={req.id}
            onNewComment={handleNewComment}
          />
        </div>
      )}

      {/* Sticky Suggest Products CTA */}
      {activeTab === "requirement" && userRole === "bijnisBuyer" && ["OPEN", "IN_PROCESS", "REVIEW_FOR_COMPLETION"].includes(req.status) && (
        <div className="fixed bottom-0 left-0 right-0 z-30 flex justify-center bg-white/90 backdrop-blur-sm border-t border-gray-200 px-4 py-3">
          <div className="w-full max-w-md">
            <button
              onClick={() => router.push(`/requirements/${req.id}/suggest-products?userId=${userId}`)}
              className="w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold text-base py-3.5 rounded-2xl transition-colors shadow-sm"
            >
              + Suggest Products
            </button>
          </div>
        </div>
      )}

      {/* Reassign bottom sheet */}
      {showReassignSheet && req.assigned_to_user_id && (
        <ReassignSheet
          requirementId={req.id}
          currentAssigneeId={req.assigned_to_user_id}
          userId={userId}
          onSuccess={handleReassignSuccess}
          onClose={() => setShowReassignSheet(false)}
        />
      )}

      {/* Category edit bottom sheet */}
      {showCategorySheet && (
        <CategoryEditSheet
          requirementId={req.id}
          currentCategory={req.category_name}
          userId={userId}
          onSuccess={handleCategoryChange}
          onClose={() => setShowCategorySheet(false)}
        />
      )}

      {/* Reopen bottom sheet */}
      {showReopenSheet && (
        <ReopenSheet
          requirementId={req.id}
          userId={userId}
          onSuccess={handleReopenSuccess}
          onClose={() => setShowReopenSheet(false)}
        />
      )}

      {/* Success toast */}
      {toast && (
        <Toast message={toast} onDismiss={() => setToast(null)} />
      )}
    </main>
  );
}

export default function RequirementDetailPage() {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <DetailContent />
    </Suspense>
  );
}
