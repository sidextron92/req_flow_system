# CLAUDE.md — reqFlow_exp

## What this project is
Darkstore requirement management app. Darkstore managers capture three types of requirements:
- **RESTOCK** — reorder products already in store
- **NEW_LABEL** — introduce a new brand/label
- **NEW_VARIETY** — add new variants of an existing brand, or create a generic variety requirement not tied to a brand

Core workflow:
- **NEW_LABEL / NEW_VARIETY** — Manager fills a form → AI extraction → category confidence check (< 90%) → missing-fields chat → fuzzy catalog matching → `PENDING_CDL_REVIEW`. NEW_VARIETY supports a **Generic requirement** checkbox that makes the label optional.
- **RESTOCK** — Manager selects label and catalog products, delivery date and remarks → **no AI extraction or CDL review** → final submission validates catalog data and releases directly to `OPEN` with supply assignment. Reopened RESTOCK clones follow the same direct-release path.
- **CDL gate (NEW_LABEL / NEW_VARIETY only)** — A `bijnisBuyer` with `users."isCDL" = true` reviews/cleans the requirement. Approval moves it to `OPEN` and resolves supply assignment from the approved catalog data; rejection moves it to terminal `CDL_REJECTED` with a reason. There is no CDL clarification/resubmission workflow. Individual and bulk CDL review reject RESTOCK.
- **Routing** — For NEW_LABEL / NEW_VARIETY, creator's `users.darkstore_id` = mapping `warehouse_id`; requirement category → `categories.supercategory_id`; warehouse × supercategory → `cdl_assignments.cdl_user_id`. Missing/ineligible mappings remain pending and unallocated. Reopened clones of these types also pass through this gate; RESTOCK never depends on CDL mappings.
- **Trader minimum context** — A `bijnisTrader` cannot submit without non-whitespace notes or an image. For RESTOCK, remarks or an attached selected catalog product image satisfy the rule. Voice transcription counts as text; an audio-only attachment does not. Enforced in the form and creation API.

## Stack
- **Next.js 16.2** App Router, TypeScript, Tailwind CSS v4
- **Supabase** for DB (PostgreSQL) + Storage (images)
- **Anthropic Claude** (haiku) + **Google Gemini** — swappable via `lib/ai.config.ts`
- **Deepgram** — Hindi voice transcription in-browser
- No auth — userId is a `BIGINT` passed as a URL param (e.g. `?userId=1`)
- Package manager: `npm`
- No `src/` dir; import alias `@/*`

## Dev commands
```bash
npm run dev    # Start dev server (localhost:3000)
npm run build  # Production build
npm run lint   # ESLint
node --test lib/__tests__/audio.test.mjs # Audio checks (Node 22.18+ / 24+)
```

## Key files
| File | Purpose |
|------|---------|
| `app/page.tsx` | Home: requirement list + "New Requirement" CTA |
| `app/requirements/[id]/page.tsx` | Detail: view/edit fields, comments, attachments |
| `app/components/RequirementForm.tsx` | Modal: type select, image upload, voice record. For RESTOCK: date picker, brand search bottom sheet, product selection bottom sheet (2×2 grid), remarks |
| `app/components/ExtractionReview.tsx` | AI review: edit JSON, category confidence check (pills), chat to fill gaps, fuzzy match |
| `app/components/CDLReview.tsx` | Assigned CDL's pending-review editor; approve/reject, Generic toggle, scoped categories, remarks, products and attachments |
| `app/components/ReviewAttachments.tsx` | Existing/new review attachments; upload through the chat bucket, append on approval |
| `app/components/ReviewAttachmentViewer.tsx` | In-app attachment viewer: image zoom/pan/swipe, PDF/audio preview, download, focus/scroll management |
| `app/components/VoiceRemarksRecorder.tsx` | CDL recording, WAV normalization, playback, transcription/retry; appends to remarks |
| `app/components/EditorIcon.tsx` | Shared lightweight SVG icons for editor controls |
| `lib/cdl.ts` | Transactional RPC wrapper, warehouse-scoped CDL category options, review notifications |
| `lib/cdl-bulk.ts` | Bulk request validation and bounded-concurrency review orchestration with per-requirement results |
| `app/api/requirements/bulk-review/route.ts` | Bulk APPROVE/REJECT endpoint, max 25 unique IDs, mandatory action, partial processing |
| `lib/audio.ts` | Browser decode and mono PCM16 WAV encoding (up to 16 kHz) |
| `lib/transcribe.ts` | Audio-container detection and Deepgram transcription with typed, actionable errors |
| `lib/date.ts` | India-calendar date helper shared by review client/API |
| `lib/ai.config.ts` | Model choice + system prompts per requirement type; exports `CATEGORY_LIST` and `CATEGORY_NAMES` |
| `lib/ai.service.ts` | Extraction logic (Anthropic + Gemini) |
| `lib/supabase.ts` | `supabase` (browser/anon) + `supabaseAdmin` (service role) |
| `lib/extraction-validation.ts` | Required fields per type; drives chat prompts |
| `lib/requirement-type.map.ts` | UI label ↔ DB enum mapping |
| `supabase/schema.sql` | Canonical fresh-database snapshot including the final CDL workflow and cron functions; not an existing-DB migration |
| `supabase/cdl-migration.sql` | Incremental CDL rollout migration for existing databases |
| `supabase/cdl-editor-update.sql` | Final review RPC update; apply after the rollout migration |
| `supabase/restock-direct-release.sql` | Latest incremental policy update: direct RESTOCK submit/reopen, shared supply resolver, release-based auto-close; apply last |
| `supabase/CDL-SETUP.md` | Rollout, mapping import, testing and deployment instructions |
| `supabase/tests/cdl-workflow.mjs` | Isolated PGlite workflow/permissions/editor/cron integration checks |
| `lib/push.service.ts` | Web Push sender — `sendPushNotification(userId, payload)`; fetches subscription, sends, cleans up 410s |
| `app/components/PushPermissionPrompt.tsx` | First-visit banner (2s delay) prompting user to enable push notifications |
| `app/settings/page.tsx` | Settings page at `/settings?userId=<id>` — shows subscription status, device info, resubscribe |
| `worker/index.js` | Service worker push handler + notificationclick deep-link opener — compiled by next-pwa and injected via `importScripts` into `sw.js` |
| `app/api/upload/chat/route.ts` | Multipart file upload endpoint → `reqflow_attachments` Supabase bucket; validates type + 5 MB; returns public URL |
| `app/api/trading-products/route.ts` | POST — Proxies to Bijnis trading API v2 (`/g/ss/retool/trading/trading-session-rm-variant-list-v2`) with `Token-X` auth; parses `stockBlockingLiveOn` into an ISO timestamp; returns `{ data: products[], resultCount }` |
| `app/api/requirements/[id]/suggest-products/route.ts` | POST — Upserts selected trading products into `mapped_products`; recalculates `products_suggested_count`; notifies creator via push |
| `app/requirements/[id]/suggest-products/page.tsx` | Suggest Products page — trading product grid with search, pagination, selection, sticky CTA |
| `app/api/requirements/[id]/reopen/route.ts` | Creator-only atomic clone with a new date; RESTOCK clones release to OPEN, other types enter CDL review |
| `app/requirements/[id]/page.tsx` | `ReopenSheet` bottom-sheet component; `Re-Opened` badge on header when `parent_requirement_id` is set |
| `vercel.json` | Cron schedule config — daily at 02:00 UTC → `/api/cron/auto-complete` |
| `app/api/cron/auto-complete/route.ts` | Daily cron — finds requirements that transitioned to `AUTO_COMPLETED` in last 25h and sends push notification to creator |

## API routes
| Route | Method | What it does |
|-------|--------|-------------|
| `/api/requirements` | GET | List requirements for a user |
| `/api/requirements` | POST | Validate trader context, upload files, create DRAFT; AI extraction is a separate request |
| `/api/requirements/[id]/extract` | POST | Initial AI extraction after files have been saved |
| `/api/requirements/assigned` | GET | Supply assignments plus pending CDL assignments for eligible buyers; creator info and comment_log included |
| `/api/requirements/[id]` | GET | Requirement, products, mapped products, audit history and assigned cdl_name |
| `/api/requirements/[id]` | PATCH | Creator-only DRAFT finalization through SUBMIT RPC → OPEN + supply assignment for RESTOCK, otherwise PENDING_CDL_REVIEW |
| `/api/requirements/[id]/review` | GET | Review eligibility and categories within the CDL's mapped supercategories for the creator's warehouse |
| `/api/requirements/[id]/review` | POST | APPROVE or REJECT; verifies scope and attachment URLs, calls transactional review RPC |
| `/api/requirements/bulk-review` | POST | Mandatory `cdlId`, `requirementIds[]`, `action`; shared `reason` required for REJECT. Reviews up to 25 unique requirements independently using saved fields; exact CDL ownership + pending-state checks and per-item results |
| `/api/requirements/cdl` | GET | Eligible CDL's pending/reviewed queues and unallocated/supply-unassigned exceptions |
| `/api/requirements/[id]/status` | PATCH | Role-gated status transition; validates role + transition, writes audit log |
| `/api/requirements/[id]/reopen` | POST | Creator-only clone through REOPEN RPC; copies content, re-routes RESTOCK directly to supply, other types to CDL review |
| `/api/requirements/[id]/assign` | PATCH | Reassign to a different bijnisBuyer; only current assignee (role=bijnisBuyer) can call; status must be OPEN or IN_PROCESS; ASSIGNMENT_CHANGE written via DB trigger; assigned_date unchanged |
| `/api/requirements/[id]/comment` | POST | Append to comment_log JSONB array; accepts optional `attachments: string[]` of Supabase public URLs; comment text is optional if attachments are present |
| `/api/requirements/[id]/suggest-products` | POST | Upserts selected trading products into `mapped_products`; recalculates `products_suggested_count`; notifies creator via push |
| `/api/trading-products` | POST | Proxies to Bijnis trading API v2 (`/g/ss/retool/trading/trading-session-rm-variant-list-v2`) with `Token-X` auth; parses `stockBlockingLiveOn` into an ISO timestamp; returns `{ data: products[], resultCount }` |
| `/api/upload/chat` | POST | Upload one image/PDF/Excel/CSV, max 5 MB; returns `{ url, file_name, storage_path }`; shared by chat and CDL attachments |
| `/api/user` | GET | User info including the additional isCDL flag |
| `/api/users/bijnisBuyers` | GET | All users with role='bijnisBuyer' (id, name, phone); used by reassign bottom sheet |
| `/api/transcribe` | POST | Audio (max 10 MB) → Hindi transcript; container sniffing and readable 4xx/5xx errors |
| `/api/ai/fill-missing` | POST | AI fills missing fields from chat input; also supports `requestType: "category_suggestions"` to return top-5 ranked categories from `CATEGORY_LIST` |
| `/api/ai/re-extract` | POST | Re-run extraction with edited system prompt |
| `/api/brand-product/fuzzy-search` | POST | Trigram fuzzy search for brands/products; accepts optional `limit` param (default 5, max 20) |
| `/api/brands/[brandId]/products` | GET | Returns all distinct products for a brand from `brand_product_data` (deduplicated by `product_name`) |
| `/api/push/subscribe` | GET | Returns `{ subscribed, device_info, created_at }` for a userId |
| `/api/push/subscribe` | POST | Upserts push subscription for a user (one per user — replaces existing) |
| `/api/push/subscribe` | DELETE | Removes push subscription for a user |
| `/api/cron/auto-complete` | GET | Protected by `CRON_SECRET`. Finds `AUTO_COMPLETED` transitions in last 25h and sends push to creators |

## DB schema (key tables)
- **users** — `id BIGINT PK`, name, role, phone, darkstore_id, darkstore_name; `"isCDL" BOOLEAN NOT NULL DEFAULT FALSE` may be true only for role `bijnisBuyer`. SQL must quote the case-sensitive flag.
- **categories** — `id UUID PK`, `category_name`, `supercategory_id`, `supercategory_name`. Canonical schema matches the live taxonomy; compatibility helpers also accept legacy `name`.
- **cdl_assignments** — `(warehouse_id TEXT, supercategory_id TEXT)` composite PK; `cdl_user_id BIGINT FK users`; optional `cdl_name TEXT`, `darkstore_name TEXT` import metadata. Warehouse ID matches users.darkstore_id, not sellerid. Routing uses IDs; detail UI uses users.name. RLS enabled, service-role access.
- **requirements** — `id UUID PK`, type (enum), status (default DRAFT, includes `AUTO_COMPLETED`), label_name, label_id, `is_generic BOOLEAN NOT NULL DEFAULT FALSE` (application allows it only for `NEW_VARIETY`), category_id, category_name (denorm), expiry_date, qty_required, `expected_price` (application requires `> 0` for NEW_LABEL/NEW_VARIETY), remarks, attachments `JSONB [{url, file_name, storage_path}]`, comment_log `JSONB`, created_by (FK users), updated_by (FK users, nullable — set by every write path for audit), assigned_to_user_id, assigned_date, `products_suggested_count INT DEFAULT 0`, `parent_requirement_id UUID FK requirements(id)` — set when a requirement is cloned via Re-Open
- **requirements (CDL/release fields)** — `cdl_user_id FK users`, `submitted_at`, `reviewed_at`, `cdl_rejection_reason`. Supply ownership (`assigned_to_user_id`, `assigned_date`) starts at direct RESTOCK submission/reopen or CDL approval for other types. Direct RESTOCK records have `submitted_at`, but no `cdl_user_id` or `reviewed_at`. No reviewed_by, review_decision, or review_version columns; the audit log records the decision-maker.
- **requirement_products** — `id UUID PK`, requirement_id FK, product_id, product_name, notes. Supports multiple captured/edited product rows.
- **mapped_products** — `id UUID PK`, productid, requirementid FK requirements(id) ON DELETE CASCADE, brandid, productname, variantid, landingprice, image_url, article_code, gender, availablestock, colorname, `stock_blocking_live_on TIMESTAMPTZ`, createdby FK users(id), createdat, updatedat. Unique index on `(requirementid, variantid)`. Stores trading products suggested by supply team against a requirement.
- **brand_product_data** — brand_name, brand_id, product_name, product_id, bijnis_buyer_id, bijnis_buyer_name, supply_tl_id, supply_tl_name, category_name, **image**, **article_code**. Has GiST trigram indexes for fuzzy search
- **ai_extractions** — requirement_id FK, extracted_data JSONB, model_used
- **status_update_log** — audit trail for status/assignment/field changes
- **push_subscriptions** — `id UUID PK`, `user_id BIGINT UNIQUE FK users`, `endpoint TEXT`, `p256dh TEXT`, `auth TEXT`, `device_info TEXT` (e.g. "Chrome on Android"), `created_at`. One row per user — upserted on re-subscribe.
- Triggers: `set_updated_at()` stamps `updated_at` BEFORE UPDATE; `log_requirement_changes()` writes to `status_update_log` AFTER UPDATE when `status` or `assigned_to_user_id` changes — reads `updated_by` as `changed_by` (NULL if not set)
- RPCs: `fuzzy_search_brands`, `fuzzy_search_products`, `append_comment`, `resolve_cdl`, `resolve_supply_owner`, `cdl_requirement_action`. Workflow/routing RPCs are service-role only. The action RPC locks rows, checks expected updated_at on review, and applies fields/products/attachments/audit/state atomically. Shared supply routing is used by both direct RESTOCK release and CDL approval.

### Database setup
- **New database:** run `supabase/schema.sql` once. It already contains the final CDL/editor functions. Import deployment-specific users, real category taxonomy, catalog, category buyer defaults, and CDL mappings; no dummy business IDs are seeded.
- **Existing database:** apply `cdl-migration.sql`, then `cdl-editor-update.sql`, then `restock-direct-release.sql` (latest policy update last). If the first two are already applied, only run the latest file. It changes functions only and performs no backfill; there were no pending RESTOCK records at rollout. Do not rerun the whole canonical snapshot.
- Optional mapping labels on an existing table: `ALTER TABLE cdl_assignments ADD COLUMN IF NOT EXISTS cdl_name TEXT, ADD COLUMN IF NOT EXISTS darkstore_name TEXT;`.
- Storage buckets: public `reqflow_images`, `reqflow_audio`, `reqflow_attachments`.

### comment_log entry shape
Each entry in `comment_log` is a JSONB object:
```json
{
  "userId": 123,
  "name": "Ravi Sharma",
  "comment": "text or empty string",
  "date": "2026-03-27T10:00:00.000Z",
  "attachments": ["https://...supabase.co/storage/v1/object/public/reqflow_attachments/123/1234567890-file.pdf"]
}
```
`attachments` is optional — omitted when there are no files. `comment` may be an empty string when only attachments are sent.

## Required env vars (.env.local)
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_KEY=
SUPABASE_BUCKET=reqflow_images
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
DEEPGRAM_API_KEY=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@reqflow.com
BIJNIS_TRADING_API_TOKEN=
CRON_SECRET=
```

## Chat Attachment System

Users can attach up to **3 files per message** in the chat window. Supported types: images (JPEG, PNG, WEBP, GIF), PDF, Excel (.xlsx/.xls), CSV. Max file size: **5 MB per file**.

### Storage
- Bucket: `reqflow_attachments` (must be created in Supabase and set to **public**)
- Storage path: `{userId}/{timestamp}-{sanitizedOriginalFilename}`
- The original filename is preserved (sanitized) in the path so it can be extracted for display without storing extra metadata

### Upload flow
1. User taps the paperclip icon → OS file/gallery picker opens
2. Files are validated client-side (type + size + count)
3. On send: images are compressed first (`compressChatImage` — max 800px, 400 KB, 65% JPEG quality)
4. Each file is POSTed individually to `/api/upload/chat` (server validates again, uploads via `supabaseAdmin`)
5. Collected URLs are included in the `POST /api/requirements/[id]/comment` payload as `attachments: string[]`

### Chat UI rendering
| Attachment type | In-chat display | On tap |
|----------------|----------------|--------|
| Image (jpg/png/webp/gif) | Thumbnail (max 200×200) | Fullscreen lightbox with pinch-to-zoom (1×–4×) |
| PDF / Excel / CSV | File icon + filename | Bottom sheet with Download / Cancel |
| Other | File icon + filename | Bottom sheet with Download / Cancel |

Key components (all in `app/requirements/[id]/page.tsx`):
- `compressChatImage` — client-side image compression before upload
- `ImageLightbox` — fullscreen overlay; pinch-to-zoom via touch distance tracking; Escape key closes
- `FileDownloadSheet` — bottom sheet modal; triggers `<a download>` on confirm
- `ChatAttachment` — renders one attachment (image thumbnail or file pill)
- `getChatFileName(url)` — strips timestamp prefix from storage path to recover display filename
- `getFileTypeLabel(url)` — returns "PDF" / "EXCEL" / "CSV" / "FILE" from URL extension

### Key constraints
- Attachment-only messages are allowed (empty `comment` string is valid if `attachments` is non-empty)
- Push notification body falls back to `"X sent N attachment(s)"` for attachment-only messages
- The attach button is disabled while sending or when 3 files are already selected

## Push Notification System

Web Push (VAPID) — free, no third-party service. Uses `web-push` npm package server-side.

### Key constraints
- **Service worker only active in production build** (`npm run build && npm start`). Push does NOT work in `npm run dev`.
- **One subscription per user** — `push_subscriptions` has `UNIQUE(user_id)`. New subscribe always replaces the old one.
- Works on Android (Chrome/Firefox) without home screen install. iOS requires home screen install.

### VAPID keys
Generated once via `npx web-push generate-vapid-keys`. Public key is `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (client-safe). Private key is `VAPID_PRIVATE_KEY` (server-only). **Never regenerate** — existing browser subscriptions will break if keys change.

### Subscription flow
1. `PushPermissionPrompt` shows a banner 2s after first page load (skipped if already subscribed or permission denied)
2. On Allow: browser creates a push subscription → POST `/api/push/subscribe` → stored in `push_subscriptions`
3. Settings page (`/settings?userId=<id>`) shows device info + "Resubscribe this device" for manual management

### Notification triggers
| Event | File | Notifies |
|-------|------|---------|
| NEW_LABEL / NEW_VARIETY submission or reopened clone | `lib/cdl.ts` | Assigned CDL |
| RESTOCK submission or reopened clone | `lib/cdl.ts` | Supply owner directly; notification does not imply CDL approval |
| CDL approval | `lib/cdl.ts` | Supply owner and creator |
| CDL rejection | `lib/cdl.ts` | Creator |
| CDL review transfer | `lib/cdl.ts` | New mapped CDL |
| Status change | `app/api/requirements/[id]/status/route.ts` | Creator (when assignee acts) or Assignee (when creator acts) |
| Reassignment | `app/api/requirements/[id]/assign/route.ts` | New assignee |
| Products suggested | `app/api/requirements/[id]/suggest-products/route.ts` | Creator |
| Auto completed | `app/api/cron/auto-complete/route.ts` | Creator (daily cron for requirements that transitioned to `AUTO_COMPLETED` in last 25h) |

All notifications are fire-and-forget (IIFE async) — failures never affect the API response.

### Service worker push handler
`worker/index.js` — next-pwa compiles this directory (default `customWorkerSrc`) and injects the output via `importScripts` into the generated `sw.js`. Handles `push` event (shows notification) and `notificationclick` event (opens deep link to requirement).

**Important:** `customWorkerSrc` expects a **directory** containing `index.js` or `index.ts`, not a filename. A file placed directly in `public/` is only precached as a static asset and never executed as SW code.

### Resubscribe behaviour
"Resubscribe this device" in Settings first calls `existing.unsubscribe()` on the current browser subscription before re-subscribing. This forces the browser to generate a new endpoint — without this, the browser returns the cached subscription and the DB upsert sees no change (so `created_at` stays stale).

---

## UI conventions
- Mobile-first, `max-w-md` centered layout
- `rounded-2xl` cards, `bg-blue-600` primary CTA
- Bottom-sheet modals with slide-up animation
- Pill buttons for fuzzy match selection (green = all options; selected has tick icon)
- `Re-Opened` badge: orange pill (`bg-orange-100 text-orange-700`) on home cards and detail header when `parent_requirement_id` is set
- `Generic` badge: violet pill on home cards and detail header when `is_generic` is true

## Architecture notes
- AI extraction returns a JSON blob; `ExtractionReview` drives a state machine: `extraction → [category-correction chat] → [missing-fields chat] → fuzzy-match → success`. The category step is skipped if `confidence.category_name ≥ 0.9` and `category_name` is non-null.
- If extraction is valid and has exact brand/product matches, the fuzzy-match view is skipped entirely
- `buildMergedExtraction()` in ExtractionReview merges selected fuzzy picks back into the extraction before saving
- Supabase anon key is used in the browser; `SUPABASE_SERVICE_KEY` is server-only (in API routes via `supabaseAdmin`)
- Switching AI provider: change `provider` in `lib/ai.config.ts` — currently Anthropic

---

## Detailed Workflow & Rules

This section documents every step end-to-end. Reference a step number when describing changes.

---

### Step 1 — Form capture (`RequirementForm.tsx` → `POST /api/requirements`)

#### 1.1 RESTOCK (manual flow — no AI extraction)
1. Manager selects **"Restock"** type.
2. Picks **Expected Delivery Date** via date input (sets `expiry_date`).
3. Taps **"Select Label Name"** → opens `BrandSearchSheet` bottom sheet.
   - Types brand name, taps **Search** → POSTs to `/api/brand-product/fuzzy-search` with `limit: 10`.
   - Results show as a scrollable list; tapping a row selects the brand and closes the sheet.
4. Once a brand is selected, **"Select Products"** CTA is enabled.
   - Tapping it opens `ProductSelectionSheet` bottom sheet.
   - Fetches `GET /api/brands/{brandId}/products` — deduplicated by `product_name`, includes `image`, `article_code`, `category_name`.
   - Products render in a **2×2 card grid** with image, checkbox, product name, article code, and category.
   - Multi-select via tap; selected cards show a green ring + checkmark.
   - **Save** button at the bottom persists selections and closes the sheet.
5. Selected products appear as removable pill tags below the CTA.
6. Manager can optionally record a **voice note** — Deepgram transcribes Hindi and appends the transcript to the **Remarks** field (not Notes).
7. On **Submit Requirement**, the client POSTs to `/api/requirements`:
   - Creates a row in `requirements` with `status = DRAFT`.
   - Sends `products` JSON array and `productImages` JSON map (first image per product).
   - Server saves product image URLs to `attachments` JSONB with `storage_path: "product-image:{product_id}"`.
   - Immediately calls `PATCH /api/requirements/[id]` to validate the saved label/products and release directly: `status = OPEN`, supply owner resolved server-side, no CDL allocation or review timestamp. Expected delivery date must be today or later (India calendar).
   - No AI extraction. No `ExtractionReview` modal.

#### 1.2 NEW_LABEL / NEW_VARIETY (AI extraction flow)
1. Manager selects requirement **type** and **category**.
   - Only **NEW_VARIETY** shows a **Generic requirement** checkbox.
   - Selecting it persists `is_generic = true`, makes `label_name` optional, and preserves the `NEW_VARIETY` type.
   - `RESTOCK` and `NEW_LABEL` can never be generic; changing away from NEW_VARIETY resets the checkbox.
2. Manager optionally uploads images and/or records a voice note (Deepgram transcribes Hindi in-browser via `POST /api/transcribe`; result is pasted into the **Notes** field).
   - Extraction images are restricted to JPEG, PNG, WEBP, and GIF. Unsupported formats such as SVG are rejected before upload and checked again by the extraction endpoint.
3. On submit, the client POSTs to `/api/requirements`:
   - Creates a row in `requirements` with `status = DRAFT`.
   - Uploads each image to Supabase Storage bucket (`reqflow_images`); stores `[{url, file_name, storage_path}]` in `attachments` JSONB.
   - Returns the saved requirement ID and storage paths. The client then calls `POST /api/requirements/[id]/extract` separately to avoid creation/upload timeouts.
   - Extraction is archived in `ai_extractions`; the response includes `extracted_data`, `model_used`, and `ai_error`.
4. Client opens `ExtractionReview` with the returned extraction. Save failures are visible in both summary and chat, with retry that preserves entered details and catalog selections.

#### 1.3 Trader minimum context
For `role = 'bijnisTrader'`, Submit is disabled and the creation API rejects requests without non-whitespace notes or a supported non-empty image. RESTOCK may use non-whitespace remarks or an attached selected product's catalog image. Voice transcription counts as notes/remarks; the audio attachment by itself does not. Other roles retain their existing creation behaviour. Server validation runs before uploading files or creating a row.

---

### Step 2 — AI Extraction (`lib/ai.service.ts` + `lib/ai.config.ts`)

2.1 Provider is set in `AI_CONFIG.provider` (`lib/ai.config.ts`) — currently `"anthropic"` (haiku). Switch to `"gemini"` there to change models.
2.2 The system prompt is **type-specific** and built fresh each call (today's date is injected):
  - **NEW_LABEL** — extracts `label_name`, `category_name`, `expiry_date`, `qty_required`, `expected_price`, `remarks`, `products[]` (max 1 representative product).
  - **NEW_VARIETY** — extracts `label_name`, `category_name`, `expiry_date`, `qty_required`, `expected_price`, `remarks`, `products[]` (multiple variants allowed). For generic varieties, the prompt treats `label_name` as optional and must not guess it.
  - **RESTOCK** — no AI prompt. RESTOCK uses the manual flow (Step 1.1) without extraction.
2.3 AI also returns `confidence{}` (per-field 0–1 score) and `extraction_notes` — `confidence` is used for the category check threshold; `extraction_notes` is hidden from the UI.
2.4 AI must **never** output `label_id` or `product_id` — those are catalog IDs resolved only via fuzzy match (Step 4).
2.5 The user can edit the system prompt in the UI and click **Re-run** to re-extract with the same images/notes.

---

### Step 3 — Category confidence check + Validation & Chat loop (`lib/extraction-validation.ts` + `/api/ai/fill-missing`)

#### 3.0 Category confidence check (runs first, before validation)
When the user clicks **Done**, `ExtractionReview` first checks `confidence.category_name`:
- If `confidence.category_name < 0.9` **or** `category_name` is null → open chat view in "Confirm Details" mode (category sub-step):
  1. POSTs to `/api/ai/fill-missing` with `requestType: "category_suggestions"` — AI returns top-5 ranked categories from `CATEGORY_LIST` ordered by likelihood.
  2. Chat shows the AI's opening message (with current category + confidence %, or "couldn't determine") and renders the suggestions as blue pill buttons.
  3. User taps a pill (auto-accepted) or types freely.
  4. Free-text is first matched case-insensitively against `CATEGORY_NAMES` (client-side). If matched → accepted. If not → sent to `/api/ai/fill-missing` (normal `fill` mode) to resolve. If AI resolves to a valid category → accepted. If still unresolved → new suggestions are fetched and shown again.
  5. Once a valid category is confirmed, `categoryCheckDone = true` and flow continues to 3.1.
- If `confidence.category_name ≥ 0.9` and `category_name` is non-null → skip category check, proceed to 3.1.

The `categoryCheckDone` flag resets when **Re-run** is used, so a new extraction always re-evaluates category confidence.

#### 3.1 Field validation
`validateExtraction()` checks required fields by type:

| Type | Required fields |
|------|----------------|
| NEW_LABEL | `label_name`, `category_name`, `expiry_date`, `qty_required`, `expected_price > 0` |
| NEW_VARIETY (non-generic) | `label_name`, `category_name`, `expiry_date`, `qty_required`, `expected_price > 0` |
| NEW_VARIETY (generic) | `category_name`, `expiry_date`, `qty_required`, `expected_price > 0`; `label_name` is optional |
| RESTOCK | No AI validation — fields are captured manually in the form (Step 1.1) |

The final PATCH repeats these checks server-side. `is_generic = true` is rejected for RESTOCK and NEW_LABEL, and an expected price of `0` or less is rejected.

3.2 If **valid** → skip to Step 4 (fuzzy match check).
3.3 If **invalid** → chat view switches to "Confirm Details" mode (missing-fields sub-step). AI is given `currentExtraction` + `missingKeys` + the user's natural language reply → returns `updated_extraction` JSON.
3.4 After each chat turn the extraction is re-validated. If now valid → proceed to Step 4. If still missing → continue chat.

#### `/api/ai/fill-missing` — request modes
| `requestType` | Behaviour |
|---------------|-----------|
| `"fill"` (default) | Fills `missingKeys` from `userMessage`. Returns `{ updated_extraction, filled_fields }`. |
| `"category_suggestions"` | Ignores `userMessage`/`missingKeys`. Uses extraction context + `CATEGORY_LIST` to return `{ category_suggestions: string[] }` (top 5, ordered by confidence). |

---

### Step 4 — Fuzzy catalog match (`/api/brand-product/fuzzy-search` + `ExtractionReview` fuzzy-match view)

#### 4.1 Search call
Client POSTs `{ label_name, product_names[] }` to `/api/brand-product/fuzzy-search`.
Server calls two Supabase RPCs (pg_trgm GiST indexes, similarity threshold 0.15):
- `fuzzy_search_brands(query, limit=5)` — returns `brand_name, brand_id, supply_tl_id, supply_tl_name, score` (DISTINCT ON lower(brand_name), tiebreak: highest score).
- `fuzzy_search_products(query, limit=5)` — returns `product_name, product_id, brand_id, brand_name, bijnis_buyer_id, bijnis_buyer_name, score` (DISTINCT ON lower(product_name), tiebreak: highest score).

Both RPCs return buyer/TL hints from `brand_product_data`. These client hints are not authoritative for supply assignment: CDL approval resolves ownership server-side from the final saved catalog IDs.

#### 4.2 Exact match detection
A result is "exact" if `lower(result_name) === lower(query)`. Exact matches are auto-applied; non-exact matches become suggestion pills.

#### 4.3 Auto-save path (no user input needed)
If **all** brands and products are either exact matches or have no suggestions → merge exact picks and save immediately (fuzzy-match view never shown).

#### 4.4 Fuzzy-match view (user picks)
Shown when at least one brand or product has suggestions but no exact match.
- **Input field** shows the current value (labeled "You entered"). It is editable only when "As typed" is selected.
- **Horizontal scroll pill row** below the input shows options:
  - First pill is always **"As typed"** — preserves the original query with no catalog ID.
  - Remaining pills are catalog suggestions (carry `brand_id`/`product_id` and buyer/TL IDs).
- **Tick icon** prefix appears on the selected pill. Selected pills use a slightly darker green (`bg-green-100`) instead of inverted colors.
- **Tap a catalog pill** → populates the input with that value, locks the input (read-only), and links the catalog ID.
- **Tap "As typed"** → reverts input to the original query, unlocks the input for editing, and clears the catalog ID.
- **Typing in the input** while "As typed" is selected automatically switches to typed mode and clears any linked catalog ID.
- **Product sections** are numbered: "Product #1", "Product #2", etc.
- **Confirm & Save** → calls `buildMergedExtraction()` then saves.
- No "Save as typed" secondary button — the user can achieve the same by keeping every section on "As typed".

#### 4.5 `buildMergedExtraction()` merge rules
- Overwrites `label_name` and `label_id` with the selected label pick (if any).
- Replaces each `product_name` / `product_id` in `products[]` with the selected product pick.
- **Label override from product**: if every selected product that has a `brand_id` shares the same `brand_id`, that `brand_id` and `brand_name` overwrite `label_id`/`label_name` (product-derived brand wins over separately matched label).
- If selected products have different `brand_id` values, the label match result stands.
- **Generic NEW_VARIETY exception**: products may still be fuzzy-matched and retain `product_id`, but product matches never populate or overwrite requirement-level `label_name` or `label_id`. Generic saves force `label_id = NULL`.

---

### Step 5 — Final save (`PATCH /api/requirements/[id]`)

The PATCH payload sent by the client:
```
userId,              ← the manager's user ID (written to requirements.updated_by for audit trigger)
type, is_generic,    ← original selected type + generic flag
label_name, label_id, category_name, expiry_date, qty_required, remarks,
products[],          ← array of { product_name, product_id, notes }
bijnis_buyer_id,     ← from the matched product's fuzzy result (null if "as typed" or no product match)
supply_tl_id,        ← from the matched brand's fuzzy result (null if "as typed" or no label match)
extracted_data,      ← full AI JSON archived in ai_extractions
model_used
```

#### 5.1 Submission gate
`lib/cdl.ts` calls `cdl_requirement_action(..., 'SUBMIT', ...)`. The RPC locks the row, verifies creator ownership and DRAFT state, validates captured data/catalog IDs and resolves `category_id`. RESTOCK releases directly to `OPEN` through shared `resolve_supply_owner`, sets `submitted_at`, and leaves CDL fields empty. NEW_LABEL / NEW_VARIETY route to a CDL using warehouse × supercategory, save `PENDING_CDL_REVIEW`, `submitted_at` and `cdl_user_id`, and keep supply ownership empty. Missing/ineligible CDL mappings never bypass review for these types.

#### 5.2 Type correction
The transactional RPC preserves RESTOCK. For other types, generic requirements preserve NEW_VARIETY; otherwise a linked label produces NEW_VARIETY and no linked label produces NEW_LABEL. A product ID alone no longer auto-converts a requirement to RESTOCK. The response includes `corrected_type`; the extraction UI shows an amber correction message when appropriate.

#### 5.3 Transactional writes
Requirement fields, replaced product rows, any supplied AI archive, and audit/state changes are committed together. Failure rolls back the entire action. RESTOCK submission notifies supply; other submissions notify the CDL. Chat/summary save errors are displayed with a retry action.

#### 5.4 Supply assignment — direct RESTOCK release or CDL approval
Shared `resolve_supply_owner` derives ownership from validated catalog IDs on RESTOCK submission/reopen and NEW_LABEL / NEW_VARIETY approval, rather than trusting `bijnis_buyer_id` / `supply_tl_id` supplied by the client:

| Priority | Source |
|----------|--------|
| 1 | Matched products' catalog `bijnis_buyer_id`, joined to an existing user |
| 2 | Matched label's catalog `supply_tl_id`, joined to an existing user |
| 3 | `category_buyer_defaults.category_name → user_id` |
| 4 | NULL; visible in the supply-unassigned exception queue |

Generic NEW_VARIETY skips product/label ownership and uses category defaults only; `label_id` is forced NULL. Candidate catalog IDs are compared as text to existing user IDs, so dirty non-numeric values do not trigger BIGINT-cast failures. `assigned_date` starts when a supply owner is resolved on release. If none resolves, status is still OPEN and the record appears in supply-unassigned exceptions (including RESTOCK without reviewed_at). Buyer defaults are deployment data, not hardcoded schema seeds.

---

### `brand_product_data` catalog table — key columns

| Column | Type | Purpose |
|--------|------|---------|
| `brand_id` | TEXT | Catalog brand identifier; stored in `requirements.label_id` |
| `brand_name` | TEXT | Fuzzy-matched against `label_name` from extraction |
| `product_id` | TEXT | Catalog product identifier; stored in `requirement_products.product_id` |
| `product_name` | TEXT | Fuzzy-matched against extracted product names |
| `bijnis_buyer_id` | TEXT (numeric) | Buyer user ID — used as `assigned_to_user_id` when a product match is found |
| `bijnis_buyer_name` | TEXT | Buyer display name (informational) |
| `supply_tl_id` | TEXT (numeric) | Supply TL user ID — used as `assigned_to_user_id` when only a brand match is found |
| `supply_tl_name` | TEXT | Supply TL display name (informational) |
| `category_name` | TEXT | Product category (auto-derived for RESTOCK from selected products) |
| `image` | TEXT | Product image URL(s); comma-separated if multiple |
| `article_code` | TEXT | Product article code for display |

GiST trigram indexes: `idx_brand_trgm` on `brand_name`, `idx_product_trgm` on `product_name`.

---

### Step 6 — Status Update workflow (`PATCH /api/requirements/[id]/status`)

#### 6.1 Status values

| Status | Meaning |
|--------|---------|
| `DRAFT` | Created by form submit; awaiting AI extraction review |
| `PENDING_CDL_REVIEW` | Submitted; awaiting assigned CDL approval or rejection |
| `CDL_REJECTED` | Terminal rejection before release to supply; reason required |
| `OPEN` | Released directly for RESTOCK or approved by CDL for other types; waiting for assignee to act |
| `IN_PROCESS` | Assignee has started working |
| `REVIEW_FOR_COMPLETION` | Assignee finished; waiting for creator's review |
| `COMPLETED` | Creator accepted the work |
| `PARTIALLY_COMPLETE` | Creator accepted partial completion |
| `INCOMPLETE` | Creator rejected the work |
| `CANNOT_BE_DONE` | Assignee marked as impossible |
| `AUTO_CLOSED` | Auto-closed in OPEN/IN_PROCESS after 30 days from release: reviewed_at, then submitted_at, then created_at fallback |
| `AUTO_COMPLETED` | Auto-completed by system after 10 days in Review for Completion with no creator action |

RESTOCK finalization performs `DRAFT → OPEN`. NEW_LABEL / NEW_VARIETY perform `DRAFT → PENDING_CDL_REVIEW → OPEN` through CDL approval. The normal supply-status endpoint cannot bypass the review gate for those types.

#### 6.2b Re-Open transition (creator-only, not a state transition)

A creator can **re-open** a closed requirement from `INCOMPLETE`, `CANNOT_BE_DONE`, or `AUTO_CLOSED`. `AUTO_COMPLETED` is **not** reopenable. This is **not** a status transition on the original row — it creates a **clone** (see Step 6.5).

#### 6.2 Role-based transition rules

A user must be the **creator** (`created_by = userId`) or the **assignee** (`assigned_to_user_id = userId`) to trigger any transition. Both sets of allowed transitions are combined if a user holds both roles.

**Creator transitions** (only valid from `REVIEW_FOR_COMPLETION`):

| From | To |
|------|----|
| REVIEW_FOR_COMPLETION | COMPLETED |
| REVIEW_FOR_COMPLETION | PARTIALLY_COMPLETE |
| REVIEW_FOR_COMPLETION | INCOMPLETE |

**Assignee transitions:**

| From | To |
|------|----|
| OPEN | IN_PROCESS |
| OPEN | CANNOT_BE_DONE |
| IN_PROCESS | REVIEW_FOR_COMPLETION |
| IN_PROCESS | CANNOT_BE_DONE |

Terminal states (no further transitions): `CDL_REJECTED`, `COMPLETED`, `PARTIALLY_COMPLETE`, `INCOMPLETE`, `CANNOT_BE_DONE`, `AUTO_CLOSED`, `AUTO_COMPLETED`.

**Full transition diagram:**
```
DRAFT → PENDING_CDL_REVIEW ──(CDL approves)──► OPEN
                └──(CDL rejects)──► CDL_REJECTED (terminal)
RESTOCK: DRAFT ──(validated direct release)──► OPEN
                   │ (assignee)
                   ▼
              IN_PROCESS ──► CANNOT_BE_DONE
                   │ (assignee)                    (creator)
                   ▼                      INCOMPLETE ───┐
        REVIEW_FOR_COMPLETION  AUTO_CLOSED ────────────┼──► Re-Open (clone)
                   │ (creator)          CANNOT_BE_DONE ─┘
           ┌───────┼───────┐         AUTO_COMPLETED (terminal, no re-open)
           ▼       ▼       ▼
       COMPLETED  PARTIALLY  INCOMPLETE
                  _COMPLETE
```

#### 6.3 API contract (`PATCH /api/requirements/[id]/status`)

Request body:
```json
{ "userId": 123, "newStatus": "IN_PROCESS" }
```

Server-side validation (in order):
1. Fetch `status`, `created_by`, `assigned_to_user_id` for the requirement (404 if missing).
2. Determine `isCreator` and `isAssignee` from `userId`.
3. Check if `newStatus` is in the allowed set for the user's role(s) and current status — return **403** if not.
4. Require at least one mapped product before the assignee enters REVIEW_FOR_COMPLETION.
5. `UPDATE requirements SET status = newStatus, updated_by = userId` (triggers DB audit log).

#### 6.4 DB audit trail

Every status change fires the `log_requirement_changes()` trigger which inserts into `status_update_log`:
- `change_type = 'STATUS_CHANGE'`
- `old_value` / `new_value` — previous and new status as text
- `changed_by` — `updated_by` from the PATCH payload

#### 6.5 UI — `StatusUpdater` component (`app/requirements/[id]/page.tsx`)

- Rendered inside `CollapsibleOverview` at the top of the detail page.
- `getAllowedTransitions(currentStatus, userId, createdBy, assignedToUserId)` computes the allowed transitions client-side (mirrors server rules).
- Only renders buttons if `allowed.length > 0`; nothing shown to users with no valid transitions.
- Each button opens a `StatusUpdateDialog` (bottom-sheet confirmation modal) before calling the API.
- Status badge in the header is color-coded: gray (DRAFT), blue (OPEN), yellow (IN_PROCESS), purple (REVIEW_FOR_COMPLETION), green (COMPLETED), red (INCOMPLETE), orange (PARTIALLY_COMPLETE).

#### 6.6 Key files

| File | Role |
|------|------|
| `app/requirements/[id]/page.tsx` | `StatusUpdater`, `StatusUpdateDialog`, `getAllowedTransitions`, `STATUS_COLORS`, `STATUS_LABELS` |
| `app/api/requirements/[id]/status/route.ts` | `PATCH` handler; `CREATOR_TRANSITIONS`, `ASSIGNEE_TRANSITIONS` constants; permission + transition validation |

---

### Step 6.5 — Re-Open workflow (`POST /api/requirements/[id]/reopen`)

#### 6.5.1 Who can reopen
- Only the **creator** (`created_by = userId`).
- The original requirement must be in one of these terminal states: `INCOMPLETE`, `CANNOT_BE_DONE`, `AUTO_CLOSED`.

#### 6.5.2 What happens
1. Client opens a **bottom-sheet** (`ReopenSheet`) asking for a **new deadline** (`expiry_date`).
2. On confirm: `POST /api/requirements/[id]/reopen` with `{ userId, newExpiryDate }`.
3. Server **clones** the original requirement into a new row:
   - Copies `type`, `label_name`, `label_id`, `is_generic`, `category_id`, `category_name`, `qty_required`, `expected_price`, `remarks`, `notes`, `attachments`
   - Sets `status = OPEN` for RESTOCK or `PENDING_CDL_REVIEW` for other types; resets `comment_log = []`, `products_suggested_count = 0`
   - Sets `parent_requirement_id = original.id`
   - Sets `created_by = original.created_by`, `updated_by = acting creator`
   - Uses the provided `newExpiryDate`
4. Server copies `requirement_products` rows to the new requirement.
5. REOPEN preserves the saved type. RESTOCK revalidates the catalog and new date, recalculates supply ownership, and releases an OPEN clone with empty CDL/review fields. NEW_LABEL / NEW_VARIETY clones route to CDL review without supply assignment.
6. Server writes the clone's initial `STATUS_CHANGE` entry (`old_value: null`, new status OPEN or PENDING_CDL_REVIEW). Fields, products, routing and initial log are atomic.
7. RESTOCK notifies the resolved supply owner directly; other clones notify their CDL.
8. The **original requirement is untouched** — it stays in its closed state forever.

#### 6.5.3 UI indicators
- **Detail page header**: orange `Re-Opened` pill badge next to the status badge when `parent_requirement_id` is set.
- **Home page cards**: orange `Re-Opened` pill badge on both "by me" and "for me" cards.
- **Re-Open button**: green `bg-green-600` button inside `CollapsibleOverview`, visible only to the creator when the status is `INCOMPLETE`, `CANNOT_BE_DONE`, or `AUTO_CLOSED`.

#### 6.5.4 Key files
| File | Role |
|------|------|
| `app/requirements/[id]/page.tsx` | `ReopenSheet` bottom-sheet component; `Re-Opened` badge on header; `canReopen` logic in `CollapsibleOverview` |
| `app/api/requirements/[id]/reopen/route.ts` | `POST` handler; calls REOPEN RPC, notifies supply or CDL based on type, returns cloned requirement ID |

---

### Step 7 — Reassign workflow (`PATCH /api/requirements/[id]/assign`)

#### 7.1 Permission rules
- Only the **current assignee** (`assigned_to_user_id = userId`) can trigger a reassignment.
- The current user's role must be `'bijnisBuyer'` (checked server-side).
- The requirement must be in status `OPEN` or `IN_PROCESS`.
- Self-assignment (`newAssigneeId = userId`) is rejected with 400.
- The new assignee must exist in the `users` table with role `'bijnisBuyer'`.

#### 7.2 DB write
- `UPDATE requirements SET assigned_to_user_id = newAssigneeId, updated_by = userId`
- `assigned_date` is **not** updated (original assignment date is preserved).
- The `log_requirement_changes()` DB trigger fires automatically and writes an `ASSIGNMENT_CHANGE` row to `status_update_log`.

#### 7.3 UI — `ReassignSheet` component (`app/requirements/[id]/page.tsx`)
- Rendered in `DetailContent` as a bottom-sheet modal (`rounded-t-2xl`, slide-up).
- Visible in `CollapsibleOverview` expanded section as a **"Change assignee"** link — only shown when:
  - `assigned_to_user_id === userId`
  - `userRole === 'bijnisBuyer'`
  - `status` is `OPEN` or `IN_PROCESS`
- Fetches `GET /api/users/bijnisBuyers` on open; shows skeleton loading state.
- Filters out the current assignee from the list (no self-assignment).
- Name search filters the list client-side.
- Each list item shows buyer name + phone number.
- On successful reassignment: closes sheet, updates `req.assigned_to_user_id` and `assignedUser` in local state, shows a `Toast` (`"Reassigned to <name>"`).
- Toast auto-dismisses after 3 seconds.

#### 7.4 Key files
| File | Role |
|------|------|
| `app/requirements/[id]/page.tsx` | `ReassignSheet`, `Toast` components; `CollapsibleOverview` reassign trigger; `handleReassignSuccess` |
| `app/api/requirements/[id]/assign/route.ts` | `PATCH` handler; permission + validation logic |
| `app/api/users/bijnisBuyers/route.ts` | `GET` handler; returns all bijnisBuyer users |

---

### Step 8 — Home page filter pills (`app/page.tsx`)

The home page has two tabs: **Requirements by me** (`byMe`) and **Req for me** (`forMe`). Each tab has its own set of named filter pills. Switching tabs resets the active filter to **All Open**.

Filter state is a `FilterKey` string in the URL's `filter` parameter (not a raw status value). Filtering logic lives in `displayedRequirements` useMemo. Detail links and Back preserve the selected filter. CDL Review is the first pill, but All Open remains the default.

#### 8.1 "Requirements by me" filters

| Filter | Label | Statuses / Logic |
|--------|-------|-----------------|
| `cdl_review` | CDL Review (first pill) | PENDING_CDL_REVIEW |
| `all_open` | All Open | OPEN, IN_PROCESS, REVIEW_FOR_COMPLETION |
| `action_pending` | Action Pending | REVIEW_FOR_COMPLETION always; plus OPEN/IN_PROCESS only when `comment_log` is non-empty and the last comment's `userId ≠ currentUserId` |
| `closed` | Closed | CDL_REJECTED, COMPLETED, INCOMPLETE, PARTIALLY_COMPLETE, CANNOT_BE_DONE, AUTO_CLOSED, AUTO_COMPLETED |

**Action Pending detail:** For OPEN/IN_PROCESS requirements, the condition is: at least one comment exists AND the last entry in `comment_log[]` has `userId !== currentUserId`. Requirements with an empty `comment_log` are excluded from this filter even if their status is OPEN or IN_PROCESS.

#### 8.2 "Req for me" filters

| Filter | Label | Statuses |
|--------|-------|---------|
| `cdl_review` | CDL Review (first pill; eligible CDL only) | Pending requirements with cdl_user_id = current user |
| `all_open` | All Open | OPEN, IN_PROCESS |
| `follow_up` | Follow Up | REVIEW_FOR_COMPLETION (assignee tracking items they've submitted, awaiting creator closure) |
| `cannot_be_done` | Cannot Be Done | CANNOT_BE_DONE |
| `incomplete` | Incomplete | INCOMPLETE, PARTIALLY_COMPLETE |
| `closed` | Closed | COMPLETED, AUTO_CLOSED, AUTO_COMPLETED |

#### 8.3 Data requirements
- Both `GET /api/requirements` (byMe) and `GET /api/requirements/assigned` (forMe) now return `comment_log` in the select.
- `GET /api/requirements/assigned` combines supply assignments with pending CDL assignments only for an eligible `bijnisBuyer` with `isCDL = true`; it excludes DRAFT but includes COMPLETED.
- Tab badge counts exclude DRAFT and terminal statuses. Pending CDL assignments contribute to the CDL's workload count.
- The CDL Review pill in Req for me is hidden from non-CDLs. There is no global CDL queue button. `/cdl?userId=<id>` remains available for reviewed and exception queues.

#### 8.4 Key constants (`app/page.tsx`)
- `BY_ME_FILTERS` / `FOR_ME_FILTERS` — ordered filter definitions `{ key, label }[]`
- `BY_ME_STATUS_SETS` / `FOR_ME_STATUS_SETS` — `Record<FilterKey, Set<string>>` for simple status-based filters
- `action_pending` is handled with custom logic (not in `BY_ME_STATUS_SETS`)

---

### Step 9 — Suggest Products workflow (`app/requirements/[id]/suggest-products/page.tsx` + `POST /api/requirements/[id]/suggest-products`)

#### 9.1 Who can suggest
A user with `role = 'bijnisBuyer'` sees **"Suggest Products"** only in `OPEN`, `IN_PROCESS`, or `REVIEW_FOR_COMPLETION`. The API enforces the same role/status restriction. Pending or rejected CDL requirements cannot receive supply suggestions. The button navigates to `/requirements/[id]/suggest-products?userId=X`.

#### 9.2 Trading API fetch
On mount the page loads the requirement to get `category_name` and `created_by`, then POSTs to `/api/trading-products` with:
- `userId = created_by` (requirement creator's ID)
- `categoryName = requirement.category_name`
- `query = search phrase` (optional)
- `start`, `size = 20`

The proxy calls `https://api.bijnis.com/g/ss/retool/trading/trading-session-rm-variant-list-v2` with `Token-X` header, parses `stockBlockingLiveOn` into an ISO timestamp, and returns `payload` array + `resultCount`.

#### 9.3 Product grid
- Two-column grid cards showing: image, checkbox, product name, color name, landing price, MRP, margin, remaining lots pill
- **Green pill** for in-stock products (`remainingLotInfo.text`)
- **Red pill** for sold out products (`text === "All Lots Sold"`)
- Sold-out products are greyed out (`opacity-50`) with disabled checkbox
- Pagination via infinite scroll (IntersectionObserver, `size = 20`)
- Search bar is sticky with debounced input + manual Search CTA

#### 9.4 Selection UX
- Tap card or checkbox to select/unselect
- **"Show X selected"** toggles a filtered view of only selected products
- In selected view: uncheck removes from selection, "Clear all" removes everything, "Back to results" returns to full list
- Selections are maintained across pagination (products already in `selectedMap` stay selected when new pages load)
- Existing mapped products are pre-selected on page load

#### 9.5 Save
Sticky bottom button **"Suggest X Products"** appears when `selectedMap.size > 0`. On click it POSTs to `/api/requirements/[id]/suggest-products` with the full selection array. Server:
1. Upserts each product into `mapped_products` (`ON CONFLICT (requirementid, variantid) DO UPDATE`)
2. Recalculates `products_suggested_count` on the requirement row
3. Sends push notification to creator: `"X products mapped for your requirement of $label_name$"`

#### 9.6 Display on detail page
A collapsible **"Suggested Products (X)"** section appears below Attachments on the requirement detail page, showing the same 2-column grid with image, name, color, landing price, available stock pill, and **Trading window** text. The trading window is rendered relative to the current date from the stored `stock_blocking_live_on` value. The text is label-free and omits the current year to stay compact:
- Same day → `Live today`
- Future, 1 day away → `Starts tomorrow`
- Future, >1 day away → `Starts 24 Sep`
- Past → `Started 21 Sep`

The home page requirement card shows a blue **"X suggested"** pill badge when `products_suggested_count > 0`.

---

### Step 10 — Auto-Complete Cron (`pg_cron` + Vercel Cron)

#### 10.1 Overview
Requirements that sit in `REVIEW_FOR_COMPLETION` for more than 10 days without any creator action are automatically moved to `AUTO_COMPLETED` by a **pg_cron** DB function. A companion **Vercel cron** sends push notifications to creators so they are aware of the closure.

#### 10.2 DB function (`auto_complete_review_requirements`)
Scheduled via `pg_cron` to run daily at **02:00 UTC**.

Logic:
1. Find all requirements with `status = 'REVIEW_FOR_COMPLETION'`.
2. For each, look up the **latest** `status_update_log` entry where `new_value = 'REVIEW_FOR_COMPLETION'`.
3. If that entry's `changed_at` is older than 10 days:
   - Update `requirements.status` to `AUTO_COMPLETED`.
   - Set `updated_by = NULL` (system action).
   - Append a system comment to `comment_log`: *"Automatically completed after 10 days in Review for Completion with no action."*
   - The existing `log_requirement_changes()` trigger automatically writes a `STATUS_CHANGE` row to `status_update_log`.

#### 10.3 Push notification cron (`/api/cron/auto-complete`)
Scheduled via `vercel.json` to run daily at **02:00 UTC**.

Logic:
1. Query `status_update_log` for rows where `change_type = 'STATUS_CHANGE'`, `new_value = 'AUTO_COMPLETED'`, and `changed_at` is within the last 25 hours. The joined requirement must still be AUTO_COMPLETED.
2. For each matching requirement, send a push notification to the creator:
   - Title: *"Requirement Auto Completed"*
   - Body: *"Your requirement 'Label Name' was automatically completed after 10 days with no action."*
   - Deep link: `/requirements/{id}?userId={creatorId}`
3. Protected by `Authorization: Bearer {CRON_SECRET}` header.

#### 10.4 Terminal status behaviour
`AUTO_COMPLETED` is a **terminal status**:
- No status transitions are allowed out of it (enforced by `TERMINAL_STATUSES` guard in `PATCH /api/requirements/[id]/status`).
- Re-open is **not** allowed (`REOPENABLE_STATUSES` excludes `AUTO_COMPLETED`).
- The requirement appears in the **Closed** filter on both home-page tabs.

#### 10.5 Key files
| File | Role |
|------|------|
| `supabase/schema.sql` | `auto_complete_review_requirements()` function + `pg_cron` schedule |
| `vercel.json` | Vercel cron schedule config |
| `app/api/cron/auto-complete/route.ts` | Push notification sender for auto-completed requirements |
| `app/api/requirements/[id]/status/route.ts` | `TERMINAL_STATUSES` guard blocks any transition from `AUTO_COMPLETED` |

---

### Step 10.5 — Auto-close and CDL exclusions

`auto_close_stale_requirements()` runs daily at 02:00 UTC and only updates `OPEN` / `IN_PROCESS` records older than 30 days measured from `COALESCE(reviewed_at, submitted_at, created_at)`. CDL review waiting time and RESTOCK draft time never consume the supply window; legacy rows fall back to creation time. Direct RESTOCK must not get a fake reviewed_at. This is an age-based policy, not a timer reset by chat messages. Both cron functions use explicit status allowlists, so neither `PENDING_CDL_REVIEW` nor `CDL_REJECTED` is auto-updated. Auto-completion checks the current status in the final UPDATE, avoiding a stale selection overwriting a concurrent decision.

---

### Step 11 — CDL review (`CDLReview.tsx` + `/api/requirements/[id]/review`)

#### 11.1 Capability and mapping
- CDL is an additional capability, **not a new role**: eligible users have `role = 'bijnisBuyer'` and `"isCDL" = true`; SQL constrains the flag to buyers.
- `cdl_assignments` maps `(warehouse_id, supercategory_id)` to an existing eligible user. Match warehouse_id with the creator's `users.darkstore_id`; do not use sellerid.
- Category master IDs determine supercategory routing. Optional mapping `cdl_name` / `darkstore_name` are import metadata; detail names come from `users.name`.
- Mapping inserts/updates/deletes and eligibility changes refresh pending allocations. Unmapped/ineligible requirements remain pending and unallocated, without supply ownership.
- A missing warehouse/supercategory mapping must never bypass review for NEW_LABEL / NEW_VARIETY. RESTOCK bypasses CDL entirely, including on reopening. Existing supply-stage records remain legacy records.

#### 11.2 Queue, detail and fields
- **CDL Review** is the first pill for creators and for eligible buyers in **Req for me**. It shows pending reviews only; pending reviews do not appear in All Open. There is no global queue CTA.
- `/cdl?userId=<id>` remains available for reviewed items, unallocated review work and approved-but-supply-unassigned exceptions.
- The detail overview includes the CDL's name. The assigned CDL sees a single pending-review editor whose header also shows **Created by** with the trader's name, with no duplicate static details beneath it and no top "Awaiting CDL review" banner. Other viewers keep the normal read-only detail layout.
- Only NEW_LABEL / NEW_VARIETY can enter this editor. Type is displayed read-only; New Variety exposes an editable **Generic requirement** checkbox. Generic makes the label optional, clears label_id, and changes assignment to category defaults. Disabling it restores label validation. RESTOCK uses its manual creation flow and direct release instead.
- Label Find performs catalog matching; selected labels show **Label Linked**. Product names/notes remain editable, but **no product recommendations, automatic product lookup or product Find CTA** are shown. Editing a name clears its product_id; unchanged linked products retain their IDs. RESTOCK catalog validation occurs on its direct submission/reopen path.
- The category dropdown contains only categories from supercategories mapped to this CDL **for the creator's warehouse**. GET filters the options; POST revalidates the scope. Do not re-add the removed category helper sentence. The SQL RPC retains transfer handling if routing changes, but the normal editor cannot choose another CDL's supercategory.
- **Expiry date** (not delivery date in this editor) must be today or later. Client, API and SQL validate it; client/API use `todayInIndia()`, SQL uses Asia/Kolkata calendar time.
- Remarks have a larger minimum height; voice transcripts append below existing remarks and remain editable. Original trader notes are available in a compact read-only disclosure.
- Shared icons, visible red delete controls and mobile-sized tap targets are used; destructive meaning must not depend on hover. Do not restore the removed generic assignment explanation, voice section title or voice instructional helper.

#### 11.3 Decisions and concurrency
- Default actions are **Reject** and **Approve**.
- Tapping Reject opens the reason textarea, changes Reject to **Confirm reject**, and replaces Approve with **Cancel**. Approval is unavailable while rejecting.
- Cancel (or the reason panel's close control) hides the textarea, clears reason/error and restores Reject/Approve. It makes no API request and keeps edited requirement fields intact.
- A non-whitespace reason is mandatory for rejection. Reject sets terminal `CDL_REJECTED` and notifies the creator; there is no clarification or resubmission state.
- Approve saves the edited fields, Generic flag, replacement products, added attachments, audit entries, OPEN state and supply assignment in one transaction. If routing changes, the RPC can keep it pending and reallocate instead of releasing it.
- The RPC locks the row, verifies reviewer eligibility/ownership and compares the expected `updated_at`. Stale requests fail and require refresh; a new chat message may also require refresh. No review_version counter is stored.
- `updated_by` and the existing audit log identify the actual decision-maker. No reviewed_by / review_decision fields or "Reviewed by CDL" badge are used. Field/product/attachment edits are stored as FIELD_UPDATE entries.

#### 11.4 Review attachments and in-app viewer
- Existing attachments are displayed and preserved. Up to **3 new files per review**, **5 MB each**, can be uploaded through `/api/upload/chat`: JPEG/PNG/WEBP/GIF, PDF, Excel and CSV.
- The upload response includes URL, filename and path. Added requirement attachments use `storage_path: "reqflow_attachments:<path>"`; original image, `product-image:` and `audio:` markers remain unchanged.
- The review API validates that new URLs belong to the configured Supabase bucket and acting user's path. SQL appends additions, never replaces the original array, in the same transaction as approval/transfer. New uploads can be removed before approval; rejection does not persist edited fields or additions.
- Tapping a thumbnail opens **ReviewAttachmentViewer** on the same screen, not a new tab. It supports image pinch zoom (1×–4×), pan, zoom/reset controls, swipe/previous/next, inline PDF/audio, file download, close, Escape/keyboard controls, focus restoration and background scroll locking. The portal keeps controls outside disabled form fieldsets.

#### 11.5 Voice transcription
- CDL uses MediaRecorder and waits for the completed recording. `lib/audio.ts` decodes the container with Web Audio, mixes channels to mono, caps the sample rate at 16 kHz and encodes a real PCM16 WAV (never just relabel compressed bytes).
- Empty/incomplete/very short recordings fail locally. Prepared audio is playable and retained for retry after request failures. On success the transcript is appended exactly once to the latest remarks value. Stop/processing/upload states block decisions until finished.
- `/api/transcribe` accepts at most 10 MB and `lib/transcribe.ts` detects actual WAV/WebM/Ogg/MP4/MP3/AAC signatures instead of trusting MIME labels. Deepgram Nova-3 uses Hindi and smart formatting. Decoder failures become actionable 422 responses; raw provider JSON is logged server-side rather than shown in the UI.
- Microphone tracks, decoding contexts, timers, request controllers and object URLs are cleaned up. Audio regression checks: `node --test lib/__tests__/audio.test.mjs` on Node 22.18+ / 24+.
- Database workflow/cron/editor checks use an isolated PGlite database. See `supabase/CDL-SETUP.md` for optional test-package installation and execution; these checks never write to Supabase.

#### 11.6 Bulk review API
- `POST /api/requirements/bulk-review` accepts `{ cdlId, requirementIds: string[], action: "APPROVE" | "REJECT", reason? }`. **Action is mandatory and has no default.** REJECT requires one non-whitespace reason, applied to all successful rejections (max 2000 characters).
- The request must contain 1–25 unique valid UUIDs. IDs are normalized/deduplicated before processing; response `summary.requested` counts unique IDs and `duplicatesSkipped` reports duplicates.
- Only an eligible `bijnisBuyer` with `isCDL = true` may act. Each requirement must be NEW_LABEL / NEW_VARIETY with exactly that `cdl_user_id` and `PENDING_CDL_REVIEW` status. RESTOCK returns per-item `REVIEW_NOT_REQUIRED`. Bulk review does not claim unallocated work.
- Approval uses existing saved fields, validates warehouse-scoped categories and invokes the same transactional RPC with the fetched `updated_at`. Mandatory fields, expiry dates, catalog IDs, Generic routing, audit logging, concurrency and supply assignment follow the individual review flow. No field edits or attachment additions are accepted by the bulk API.
- Up to three decisions run concurrently. Each RPC is its own transaction; an item failure does not roll back successful items. Results retain input order, with status/assignment for successes and code/error for failures. A valid batch returns HTTP 200 even when some or all items fail; malformed requests return 400, ineligible CDLs 403, and request-wide database errors 500.
- Approved-but-supply-unassigned records return `status: OPEN, assignedToUserId: null`. If routing changes during processing, the actual returned pending/transfer state is reported rather than labelled approved. Notifications run only for successful actions using Next.js `after()`.
- No SQL migration is needed for this endpoint. Request/orchestration tests: `node --test lib/__tests__/cdl-bulk.test.mjs`; `supabase/tests/cdl-workflow.mjs` also exercises real bulk approvals/rejections and supply assignment in the isolated database.

## Known quirks
- Folder name `reqFlow_exp` has capitals — was scaffolded in `/tmp/reqflow-exp` then moved
- Stray `package-lock.json` at `/Users/bijnis/` causes a Next.js workspace root warning (harmless)
- `viewport` must use `export const viewport: Viewport` (not inside `metadata`) in Next.js 16
- No Supabase Auth — never add it without a larger refactor; userId from URL param is intentional for now
- Home page uses a `mounted` guard (`if (!mounted) return <HomeSkeleton />`) to prevent hydration mismatch — the server renders the skeleton (no URL params), client renders the real content after mount. The hydration warning in dev mode is a false positive; production is unaffected.
