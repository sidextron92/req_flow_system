// Node 22.18+ / 24+: node --test lib/__tests__/cdl-bulk.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { BulkReviewError, parseBulkReviewRequest, processBulkReview } from '../cdl-bulk.ts';

const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const request = (overrides = {}) => parseBulkReviewRequest({ cdlId: 2, action: 'APPROVE', requirementIds: [id(1)], ...overrides });
const row = (n, overrides = {}) => ({ id: id(n), type: 'NEW_LABEL', cdl_user_id: 2, status: 'PENDING_CDL_REVIEW', created_by: 1,
  category_name: 'Slippers', updated_at: '2026-12-03T10:00:00.000123Z', ...overrides });

function dependencies(rows, overrides = {}) {
  const calls = [];
  return { calls, ports: {
    getReviewer: async () => ({ data: { role: 'bijnisBuyer', isCDL: true }, error: null }),
    getRequirements: async () => ({ data: rows, error: null }),
    getCategories: async () => [{ name: 'Slippers' }],
    review: async (...args) => { calls.push(args); return { data: { id: args[0], status: args[2] === 'APPROVE' ? 'OPEN' : 'CDL_REJECTED', notify_user_id: 4 }, error: null }; },
    ...overrides,
  } };
}

test('action is mandatory and malformed requests are rejected before processing', () => {
  for (const body of [null, [], {}, { cdlId: 2, requirementIds: [id(1)] },
    { cdlId: 2, requirementIds: [id(1)], action: 'approve' },
    { cdlId: true, requirementIds: [id(1)], action: 'APPROVE' },
    { cdlId: 2, requirementIds: [], action: 'APPROVE' },
    { cdlId: 2, requirementIds: ['invalid'], action: 'APPROVE' },
    { cdlId: 2, requirementIds: [id(1)], action: 'APPROVE', fields: { category_name: 'Shirts' } }]) {
    assert.throws(() => parseBulkReviewRequest(body), BulkReviewError);
  }
});

test('rejection requires one non-whitespace reason and trims it', () => {
  for (const reason of [undefined, '', ' \n ', 42, 'x'.repeat(2001)]) assert.throws(() => request({ action: 'REJECT', reason }), /reason/i);
  assert.equal(request({ action: 'REJECT', reason: '  No longer relevant  ' }).reason, 'No longer relevant');
});

test('IDs are deduplicated case-insensitively and the limit is 25 unique IDs', () => {
  const value = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const parsed = request({ cdlId: '2', requirementIds: [value, value.toUpperCase(), ` ${value} `] });
  assert.deepEqual(parsed.requirementIds, [value]); assert.equal(parsed.duplicatesSkipped, 2);
  assert.equal(request({ requirementIds: Array.from({ length: 25 }, (_, n) => id(n)) }).requirementIds.length, 25);
  assert.throws(() => request({ requirementIds: Array.from({ length: 26 }, (_, n) => id(n)) }), /25/);
});

test('only eligible CDL buyers can process a batch', async () => {
  for (const data of [null, { role: 'bijnisBuyer', isCDL: false }, { role: 'bijnisTrader', isCDL: true }]) {
    const fake = dependencies([row(1)], { getReviewer: async () => ({ data, error: null }) });
    await assert.rejects(() => processBulkReview(request(), fake.ports), error => error instanceof BulkReviewError && error.status === 403);
    assert.equal(fake.calls.length, 0);
  }
});

test('initial database failures abort the request before any decisions', async () => {
  const fake = dependencies([row(1)], { getRequirements: async () => ({ data: null, error: { message: 'database unavailable' } }) });
  await assert.rejects(() => processBulkReview(request(), fake.ports), error => error.status === 500);
  assert.equal(fake.calls.length, 0);
});

test('missing, mismatched, unallocated and non-pending requirements fail independently', async () => {
  const fake = dependencies([row(1), row(2, { cdl_user_id: 3 }), row(3, { cdl_user_id: null }), row(4, { status: 'OPEN' })]);
  const { response, notifications } = await processBulkReview(request({ requirementIds: [id(1), id(2), id(3), id(4), id(5)] }), fake.ports);
  assert.deepEqual(response.summary, { requested: 5, succeeded: 1, failed: 4, duplicatesSkipped: 0 });
  assert.deepEqual(response.results.map(result => result.success ? result.status : result.code), ['OPEN', 'CDL_MISMATCH', 'CDL_MISMATCH', 'INVALID_STATUS', 'NOT_FOUND']);
  assert.equal(fake.calls.length, 1); assert.equal(notifications.length, 1);
  assert.equal(response.results[0].assignedToUserId, 4);
});

test('RESTOCK cannot be approved or rejected through bulk CDL review', async () => {
  for (const action of ['APPROVE','REJECT']) {
    const fake = dependencies([row(1,{type:'RESTOCK'})]);
    const {response,notifications}=await processBulkReview(request({action,reason:'Not relevant'}),fake.ports);
    assert.equal(response.results[0].code,'REVIEW_NOT_REQUIRED'); assert.equal(fake.calls.length,0); assert.equal(notifications.length,0);
  }
});

test('bulk approvals validate category scope and use the fetched concurrency timestamp without field edits', async () => {
  let scopes = 0;
  const fake = dependencies([row(1), row(2, { category_name: 'Shirts' }), row(3)], {
    getCategories: async () => { scopes++; return [{ name: 'Slippers' }]; },
  });
  const { response } = await processBulkReview(request({ requirementIds: [id(1), id(2), id(3)] }), fake.ports);
  assert.equal(response.results[1].code, 'CATEGORY_OUT_OF_SCOPE'); assert.equal(scopes, 1);
  for (const call of fake.calls) {
    assert.equal(call[1], 2); assert.equal(call[2], 'APPROVE'); assert.deepEqual(call[3], {});
    assert.equal(call[4], row(1).updated_at);
  }
});

test('validation errors and stale decisions do not stop other approvals or trigger notifications', async () => {
  const errors = [null, { code: 'P0001', message: 'Expiry date must be today or later' }, { code: 'P0001', message: 'Requirement changed. Refresh before reviewing' }];
  const fake = dependencies([row(1), row(2), row(3)], { review: async requirementId => {
    const error = errors[Number(requirementId.slice(-1)) - 1];
    return error ? { data: null, error } : { data: { id: requirementId, status: 'OPEN', notify_user_id: null }, error: null };
  } });
  const { response, notifications } = await processBulkReview(request({ requirementIds: [id(1), id(2), id(3)] }), fake.ports);
  assert.equal(response.results[0].assignedToUserId, null);
  assert.equal(response.results[1].code, 'VALIDATION_FAILED'); assert.equal(response.results[2].code, 'STALE_REQUIREMENT');
  assert.equal(response.summary.succeeded, 1); assert.equal(notifications.length, 1);
});

test('rejection uses the shared reason and does not require approval-only category validation', async () => {
  const fake = dependencies([row(1), row(2)], { getCategories: async () => { throw new Error('Must not be called'); } });
  const { response } = await processBulkReview(request({ action: 'REJECT', reason: 'Not relevant', requirementIds: [id(1), id(2)] }), fake.ports);
  assert.equal(response.summary.succeeded, 2);
  assert.ok(response.results.every(result => result.status === 'CDL_REJECTED'));
  assert.ok(fake.calls.every(call => call[2] === 'REJECT' && call[3].reason === 'Not relevant'));
});

test('batch concurrency is capped at three and results retain input order', async () => {
  let active = 0; let maximum = 0;
  const ids = Array.from({ length: 8 }, (_, n) => id(n + 1));
  const fake = dependencies(ids.map((_, n) => row(n + 1)), { review: async requirementId => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, Number(requirementId.slice(-1)) % 2 ? 10 : 1));
    active--;
    return { data: { id: requirementId, status: 'OPEN', notify_user_id: 4 }, error: null };
  } });
  const { response } = await processBulkReview(request({ requirementIds: ids }), fake.ports);
  assert.equal(maximum, 3); assert.equal(response.summary.succeeded, 8);
  assert.deepEqual(response.results.map(result => result.requirementId), ids);
});

test('thrown per-item errors are isolated and duplicate IDs are never reviewed twice', async t => {
  t.mock.method(console, 'error', () => {});
  const fake = dependencies([row(1), row(2)], { review: async requirementId => {
    if (requirementId === id(1)) throw new Error('Network failure');
    return { data: { id: requirementId, status: 'OPEN', notify_user_id: 4 }, error: null };
  } });
  const { response, notifications } = await processBulkReview(request({ requirementIds: [id(1), id(1), id(2)] }), fake.ports);
  assert.deepEqual(response.summary, { requested: 2, succeeded: 1, failed: 1, duplicatesSkipped: 1 });
  assert.equal(response.results[0].code, 'PROCESSING_FAILED'); assert.equal(notifications.length, 1);
  const deduped = dependencies([row(1)]);
  await processBulkReview(request({ requirementIds: [id(1), id(1)] }), deduped.ports);
  assert.equal(deduped.calls.length, 1);
});

test('a review transferred by the transactional workflow is reported as pending, not as approved', async () => {
  const fake = dependencies([row(1)], { review: async requirementId => ({ data: { id: requirementId, status: 'PENDING_CDL_REVIEW', notify_user_id: 3 }, error: null }) });
  const { response } = await processBulkReview(request(), fake.ports);
  assert.equal(response.results[0].status, 'PENDING_CDL_REVIEW'); assert.equal(response.results[0].assignedToUserId, null);
});
