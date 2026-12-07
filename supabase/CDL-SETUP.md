# CDL rollout

## Apply the database migration

**Existing database:** run **`supabase/cdl-migration.sql`**, then **`supabase/cdl-editor-update.sql`**, then **`supabase/restock-direct-release.sql`** in the Supabase SQL Editor before deploying. If the first two are already applied, **only run `restock-direct-release.sql`**. Do not rerun `schema.sql` on an existing database.

**New database:** run **`supabase/schema.sql`** once. It is the canonical snapshot and already includes the final CDL/editor functions, direct RESTOCK release, category taxonomy columns, buyer defaults, chat/push tables and cron functions. No follow-up workflow migration is needed. Import deployment-specific users, real categories/catalog, buyer defaults and CDL mappings after creating the schema; it does not seed placeholder business data.

The editor update supports Generic edits, attachment additions, and the non-backdated expiry rule. The latest RESTOCK update adds shared supply routing, direct submission/reopening, and release-based auto-close timing. These updates require no table alterations. Incremental SQL files are safe to re-run; **always run `restock-direct-release.sql` last** so earlier RPC definitions do not restore the old all-types review policy.

The latest migration changes functions only and performs no data backfill. There were no RESTOCK records pending CDL review at rollout. New and reopened RESTOCK releases directly to supply; NEW_LABEL / NEW_VARIETY still require CDL review. Existing supply-stage requirements are preserved.

The live and canonical category tables use `category_name` and `supercategory_id`; the migration also supports legacy `name`. Category IDs remain UUIDs. Ensure every selectable category exists in `categories` and has its supercategory ID populated.

## Enable CDLs and import routing

CDLs retain `role = 'bijnisBuyer'`. Enable the case-sensitive flag using quoted SQL:

```sql
UPDATE users
SET "isCDL" = true
WHERE id IN (1531168135, 1730777486)
  AND role = 'bijnisBuyer';
```

Import the dictionary into `cdl_assignments`, retaining these columns:

| Dictionary | Database column |
| --- | --- |
| warehouseid | warehouse_id |
| supercategoryid | supercategory_id |
| Userid | cdl_user_id |

`warehouse_id` matches the trader's `users.darkstore_id`, **not** sellerid. Warehouse and supercategory IDs are stored as text to match external identifiers consistently; CDL user IDs are BIGINT foreign keys. Each warehouse/supercategory pair must be unique. Import only rows with a valid CDL user ID. Names, emails, and seller IDs are not needed for routing.

The canonical table includes optional `cdl_name` and `darkstore_name` metadata columns. On an existing mapping table that does not have them, run:

```sql
ALTER TABLE cdl_assignments
  ADD COLUMN IF NOT EXISTS cdl_name TEXT,
  ADD COLUMN IF NOT EXISTS darkstore_name TEXT;
```

```sql
INSERT INTO cdl_assignments (warehouse_id, supercategory_id, cdl_user_id)
VALUES ('21', '1', 1531168135), ('21', '2', 1730777486)
ON CONFLICT (warehouse_id, supercategory_id)
DO UPDATE SET cdl_user_id = EXCLUDED.cdl_user_id;
```

Mapping changes and changes to CDL eligibility reroute pending requirements automatically. Changes to a trader's darkstore/category master data should be followed by a routing refresh, for example:

```sql
UPDATE cdl_assignments SET cdl_user_id = cdl_user_id;
```

## Workflow

- RESTOCK: `DRAFT → OPEN` on validated submission, with supply assignment. Reopened RESTOCK clones also release directly to OPEN.
- NEW_LABEL / NEW_VARIETY: `DRAFT → PENDING_CDL_REVIEW`. Assigned eligible CDL: edit and approve (`OPEN`) or reject (`CDL_REJECTED`, reason required).
- Reject mode replaces Approve with Cancel. Cancel hides and clears the reason, restores Approve, and preserves edited fields without making a request.
- A supercategory edit transfers review if the warehouse/supercategory pair resolves to another CDL; an unmapped pair remains pending and unallocated.
- Shared `resolve_supply_owner` derives supply ownership from validated catalog IDs on direct RESTOCK submission/reopening or CDL approval. Generic varieties use category-default supply assignment only. RESTOCK does not require a CDL mapping.
- Rejected requirements are terminal. Existing reopenable supply statuses clone: RESTOCK goes to OPEN; NEW_LABEL / NEW_VARIETY go to CDL review.
- Direct RESTOCK sets `submitted_at` but leaves `cdl_user_id` and `reviewed_at` empty. It notifies supply directly; notification wording does not imply CDL approval.
- Creators find pending reviews under **Requirements by me → CDL Review**, outside All Open.
- Eligible buyers find their pending review assignments under **Requirements for me → CDL Review**. This filter is visible only for buyers with `isCDL = true`.
- The detail overview displays the assigned CDL's name.
- The editor's category dropdown is restricted to supercategories mapped to the acting CDL for the creator's warehouse. The review API validates this scope again before approval.
- CDL Review is the first filter pill for creators and eligible CDLs.
- An assigned CDL's pending-review detail page shows one editor rather than duplicate static sections. It includes the requirement type, Generic checkbox for New Variety, expiry date (today or later, India timezone), larger remarks, voice transcription appended to remarks, editable product names without recommendations, and existing/new attachments.
- New review attachments use the existing `reqflow_attachments` bucket (images/PDF/Excel/CSV, 5 MB each, up to three added during a review). They are appended atomically on approval or review transfer; original attachments are preserved. New attachment paths are tagged `reqflow_attachments:<path>` to distinguish them from the original image bucket.
- CDL voice remarks are decoded in the browser and re-encoded to mono PCM16 WAV (up to 16 kHz) before transcription, avoiding browser-specific compressed container incompatibilities. Empty/very short recordings are rejected locally. The latest recording can be played back, and failed requests can be retried without re-recording. The server detects the actual audio container and returns actionable transcription errors.
- The standalone `/cdl?userId=<id>` page remains available for review-history and exception management, including unallocated review and released-but-supply-unassigned queues. The latter includes direct RESTOCK with no reviewed_at.
- Approval/rejection and field/product changes are recorded in the existing audit history. There is no separate review-decision column, version counter, or reviewed badge.

## Scheduled jobs

The migration replaces both existing pg_cron functions without changing their schedules:

- Auto-close: **only OPEN / IN_PROCESS**, 30 days from `COALESCE(reviewed_at, submitted_at, created_at)`. CDL-reviewed types use the approval timestamp; direct RESTOCK uses its submission/release timestamp; legacy records fall back to creation. Draft/review waiting time never consumes the supply window.
- Auto-complete: **only REVIEW_FOR_COMPLETION**, 10 days from its latest status transition; the final update checks the current state atomically.
- Pending CDL reviews and CDL rejections cannot be changed by either job.
- Vercel's notification cron additionally checks that the current status is still AUTO_COMPLETED.

## Bulk review endpoint

`POST /api/requirements/bulk-review` uses the already-installed review RPC. **No additional SQL migration is required.**

Approval request:

```json
{
  "cdlId": 1531168135,
  "action": "APPROVE",
  "requirementIds": [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222"
  ]
}
```

Rejection uses the same shape with `"action": "REJECT"` and a shared `"reason": "Demand is no longer relevant."`.

- `action` is mandatory: `APPROVE` or `REJECT`. REJECT requires a trimmed, non-empty reason of at most 2000 characters.
- Up to 25 **unique** valid requirement UUIDs per batch. Duplicates are skipped. Replace the example UUIDs with real requirement IDs.
- The acting user must be a buyer with `isCDL = true`. Every item must be NEW_LABEL / NEW_VARIETY with the provided `cdl_user_id` and `PENDING_CDL_REVIEW` status. RESTOCK fails individually with `REVIEW_NOT_REQUIRED`. Unallocated or other-CDL requirements also fail individually.
- Approval uses saved fields and the same category scope, validation, supply routing and audit rules as individual approval. It does not accept edits. Expired or incomplete requirements fail and must be edited individually.
- Each item is a separate transaction; partial processing is allowed. Up to three items are processed concurrently. Successful actions trigger the usual notifications after the HTTP response.
- A valid batch returns HTTP 200, including mixed/all-failure batches. Request validation fails with 400; ineligible CDL with 403; request-wide database failures with 500.

Example partial response:

```json
{
  "action": "APPROVE",
  "summary": { "requested": 2, "succeeded": 1, "failed": 1, "duplicatesSkipped": 0 },
  "results": [
    {
      "requirementId": "11111111-1111-4111-8111-111111111111",
      "success": true,
      "status": "OPEN",
      "assignedToUserId": 12345
    },
    {
      "requirementId": "22222222-2222-4222-8222-222222222222",
      "success": false,
      "code": "CDL_MISMATCH",
      "error": "This requirement is not assigned to the provided CDL"
    }
  ]
}
```

`summary.requested` counts unique IDs; result order follows the deduplicated input order. An approval with no resolved supply owner returns `OPEN` and `assignedToUserId: null`, and remains visible in the exception queue. If a mapping changes during processing, check the actual returned status: a transferred item may remain pending rather than OPEN. Retry only failed items after resolving their errors; already-reviewed requirements are rejected as not pending.

Per-item error codes include `NOT_FOUND`, `REVIEW_NOT_REQUIRED`, `CDL_MISMATCH`, `INVALID_STATUS`, `CATEGORY_OUT_OF_SCOPE`, `STALE_REQUIREMENT`, `FORBIDDEN`, `VALIDATION_FAILED` and `PROCESSING_FAILED`.

## Deployment smoke checks

### Isolated integration checks

`supabase/tests/cdl-workflow.mjs` runs the actual migration against an in-memory PostgreSQL instance, including reapplying the migration. It never connects to Supabase. It requires the optional `@electric-sql/pglite` test package, which can be installed outside the application workspace:

```bash
npm install --prefix /tmp/reqflow-cdl-test --no-audit --no-fund @electric-sql/pglite
PGLITE_MODULE=/tmp/reqflow-cdl-test/node_modules/@electric-sql/pglite/dist/index.js node supabase/tests/cdl-workflow.mjs
PGLITE_MODULE=/tmp/reqflow-cdl-test/node_modules/@electric-sql/pglite/dist/index.js node supabase/tests/schema-snapshot.mjs
```

The schema-snapshot check installs `schema.sql` in a fresh embedded database using real `pg_trgm` and a scheduling shim for `pg_cron`. It verifies that the workflow/supply/cron functions match `restock-direct-release.sql`, then exercises direct RESTOCK submission, CDL approval, attachments, chat and cron functions.

### Live smoke checks after setup

1. Submit a RESTOCK: verify OPEN, supply routing, submitted_at set, and empty CDL/review fields—even without a CDL mapping. Submit an AI-extracted requirement: verify pending status, CDL routing, and empty supply assignment.
2. Open the CDL queue as the mapped buyer; edit fields and catalog products, then approve. Verify OPEN, supply routing, field history, and notifications.
3. Reject another requirement; verify the trader sees the reason and no supply action is available.
4. Submit with a missing mapping; verify Unallocated. Import the mapping and confirm it moves into the mapped CDL's pending queue.
5. Verify the category dropdown contains only this CDL's mapped supercategories for the creator's warehouse; an out-of-scope API selection must be rejected. The SQL transfer path remains covered by the isolated workflow checks.
6. Open two review tabs; decide in one, then verify the stale decision in the other fails. Also check that a new chat message requires the reviewer to refresh.
7. Reopen a closed RESTOCK: verify its clone is OPEN with recalculated supply assignment and empty CDL/review fields. Reopen another type: verify its clone is pending CDL review.
8. Verify both pg_cron functions leave pending and rejected records untouched, and that old drafts newly submitted as RESTOCK or newly approved CDL requirements receive a fresh 30-day supply window.

### Audio regression checks

Using Node 22.18+ or Node 24+, run:

```bash
node --test lib/__tests__/audio.test.mjs
```

These checks cover WAV headers, mono mixing, sample-rate conversion, empty/corrupt recordings, browser decoding and cleanup, server MIME detection, and Deepgram request/error handling with a mocked provider. Also verify recording and playback on the mobile browsers used by CDLs.

### Bulk API regression checks

```bash
node --test lib/__tests__/cdl-bulk.test.mjs
```

These checks cover mandatory action, reason validation, deduplication/limits, eligibility, exact ownership and state checks, category scope, partial failures, stale decisions, notifications and bounded concurrency. The isolated `cdl-workflow.mjs` suite additionally verifies real catalog/category supply assignment and rejection audit entries through the bulk orchestrator.
