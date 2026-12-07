export type BulkReviewAction = "APPROVE" | "REJECT";

export interface BulkReviewRequest {
  cdlId: number;
  requirementIds: string[];
  action: BulkReviewAction;
  reason?: string;
  duplicatesSkipped: number;
}

export class BulkReviewError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "BulkReviewError";
    this.status = status;
  }
}

export function parseBulkReviewRequest(body: unknown): BulkReviewRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BulkReviewError("A JSON object is required");
  const value = body as Record<string, unknown>;
  const allowedKeys = new Set(["cdlId", "requirementIds", "action", "reason"]);
  if (Object.keys(value).some(key => !allowedKeys.has(key))) {
    throw new BulkReviewError("Only cdlId, requirementIds, action and reason are supported; bulk review uses saved requirement fields");
  }
  const validIdType = typeof value.cdlId === "number" || (typeof value.cdlId === "string" && /^\d+$/.test(value.cdlId));
  if (!validIdType) throw new BulkReviewError("A valid cdlId is required");
  const cdlId = Number(value.cdlId);
  if (!Number.isSafeInteger(cdlId) || cdlId <= 0) throw new BulkReviewError("A valid cdlId is required");
  if (value.action !== "APPROVE" && value.action !== "REJECT") throw new BulkReviewError("action is required and must be APPROVE or REJECT");
  if (!Array.isArray(value.requirementIds) || !value.requirementIds.length) throw new BulkReviewError("requirementIds must be a non-empty array of UUIDs");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const normalized = value.requirementIds.map(id => {
    if (typeof id !== "string" || !uuid.test(id.trim())) throw new BulkReviewError("Every requirementId must be a valid UUID");
    return id.trim().toLowerCase();
  });
  const requirementIds = [...new Set(normalized)];
  if (requirementIds.length > 25) throw new BulkReviewError("A maximum of 25 unique requirements can be reviewed per request");
  let reason: string | undefined;
  if (value.action === "REJECT") {
    if (typeof value.reason !== "string" || !value.reason.trim()) throw new BulkReviewError("A rejection reason is required");
    reason = value.reason.trim();
    if (reason.length > 2000) throw new BulkReviewError("Rejection reason must be 2000 characters or fewer");
  }
  return { cdlId, requirementIds, action: value.action, reason, duplicatesSkipped: normalized.length - requirementIds.length };
}

interface QueryError { message: string; code?: string }
interface QueryResult<T> { data: T | null; error: QueryError | null }

export interface BulkReviewRequirement {
  id: string;
  type: string;
  cdl_user_id: number | string | null;
  status: string;
  created_by: number;
  category_name: string | null;
  updated_at: string;
}

export interface BulkReviewRPCResult extends Record<string, unknown> {
  id: string;
  status: string;
  // For OPEN, the existing RPC returns the resolved supply owner as this recipient.
  notify_user_id?: number | string | null;
  creator_id?: number | string;
}

export interface BulkReviewDependencies {
  getReviewer: (cdlId: number) => PromiseLike<QueryResult<{ role: string; isCDL: boolean }>>;
  getRequirements: (ids: string[]) => PromiseLike<QueryResult<BulkReviewRequirement[]>>;
  getCategories: (cdlId: number, creatorId: number) => Promise<{ name: string }[]>;
  review: (id: string, cdlId: number, action: BulkReviewAction, fields: Record<string, unknown>, updatedAt: string) => PromiseLike<QueryResult<BulkReviewRPCResult>>;
}

export type BulkReviewItem = {
  requirementId: string;
  success: true;
  status: string;
  assignedToUserId: number | null;
} | {
  requirementId: string;
  success: false;
  code: string;
  error: string;
};

function rpcFailure(error: QueryError) {
  if (/Requirement changed/i.test(error.message)) return { code: "STALE_REQUIREMENT", error: error.message };
  if (/no longer pending/i.test(error.message)) return { code: "INVALID_STATUS", error: error.message };
  if (/another CDL/i.test(error.message)) return { code: "CDL_MISMATCH", error: error.message };
  if (/CDL permission/i.test(error.message)) return { code: "FORBIDDEN", error: error.message };
  if (error.code === "P0001") return { code: "VALIDATION_FAILED", error: error.message };
  return { code: "PROCESSING_FAILED", error: "Could not process this requirement. Please retry." };
}

export async function processBulkReview(request: BulkReviewRequest, dependencies: BulkReviewDependencies) {
  const reviewer = await dependencies.getReviewer(request.cdlId);
  if (reviewer.error) throw new BulkReviewError("Unable to validate the CDL. Please retry.", 500);
  if (!reviewer.data || reviewer.data.role !== "bijnisBuyer" || reviewer.data.isCDL !== true) {
    throw new BulkReviewError("An eligible bijnisBuyer with isCDL enabled is required", 403);
  }
  const fetched = await dependencies.getRequirements(request.requirementIds);
  if (fetched.error) throw new BulkReviewError("Unable to load requirements. No requirements were processed.", 500);
  const requirements = new Map((fetched.data ?? []).map(row => [row.id.toLowerCase(), row]));
  const categories = new Map<number, Promise<{ name: string }[]>>();
  const results: BulkReviewItem[] = new Array(request.requirementIds.length);
  const notifications: BulkReviewRPCResult[] = [];
  let cursor = 0;

  async function process(id: string): Promise<BulkReviewItem> {
    const failure = (code: string, error: string): BulkReviewItem => ({ requirementId: id, success: false, code, error });
    const requirement = requirements.get(id);
    if (!requirement) return failure("NOT_FOUND", "Requirement not found");
    if (requirement.type === "RESTOCK") return failure("REVIEW_NOT_REQUIRED", "Restock requirements do not require CDL review");
    // Unlike single review, bulk review never claims an unallocated requirement.
    if (requirement.cdl_user_id == null || Number(requirement.cdl_user_id) !== request.cdlId) {
      return failure("CDL_MISMATCH", "This requirement is not assigned to the provided CDL");
    }
    if (requirement.status !== "PENDING_CDL_REVIEW") return failure("INVALID_STATUS", "Requirement is not pending CDL review");
    if (request.action === "APPROVE") {
      if (!categories.has(requirement.created_by)) categories.set(requirement.created_by, dependencies.getCategories(request.cdlId, requirement.created_by));
      const allowed = await categories.get(requirement.created_by)!;
      if (!requirement.category_name || !allowed.some(category => category.name.toLowerCase() === requirement.category_name!.toLowerCase())) {
        return failure("CATEGORY_OUT_OF_SCOPE", "The requirement category is outside your assigned supercategories for this warehouse");
      }
    }
    const { data, error } = await dependencies.review(id, request.cdlId, request.action,
      request.action === "REJECT" ? { reason: request.reason } : {}, requirement.updated_at);
    if (error) {
      if (error.code !== "P0001") console.error("Bulk CDL review RPC failed", { requirementId: id, error });
      const mapped = rpcFailure(error);
      return failure(mapped.code, mapped.error);
    }
    if (!data) return failure("PROCESSING_FAILED", "No review result was returned. Refresh the requirement before retrying.");
    notifications.push(data);
    return { requirementId: id, success: true, status: data.status,
      assignedToUserId: data.status === "OPEN" && data.notify_user_id != null ? Number(data.notify_user_id) : null };
  }

  async function worker() {
    while (cursor < request.requirementIds.length) {
      const index = cursor++;
      const id = request.requirementIds[index];
      try { results[index] = await process(id); }
      catch (error) {
        console.error("Bulk CDL review item failed", { requirementId: id, error });
        results[index] = { requirementId: id, success: false, code: "PROCESSING_FAILED", error: "Could not process this requirement. Please retry." };
      }
    }
  }
  // Each RPC is a separate transaction. A failed item never rolls back other items.
  await Promise.all(Array.from({ length: Math.min(3, request.requirementIds.length) }, worker));
  const succeeded = results.filter(result => result.success).length;
  return {
    response: { action: request.action, summary: { requested: request.requirementIds.length,
      succeeded, failed: results.length - succeeded, duplicatesSkipped: request.duplicatesSkipped }, results },
    notifications,
  };
}
