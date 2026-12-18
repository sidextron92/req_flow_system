// node --test lib/__tests__/requirement-upload.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequirement, MAX_CREATION_BYTES } from '../requirement-upload.ts';
import { formTextLength, matchesFormTextLength } from '../form-data.ts';

const reference = '0ab5bf66-da93-4c7f-9e2a-97f120acff1c';
function form(notes = '') {
  const value = new FormData();
  value.set('userId', '123');
  value.set('type', 'New Variety');
  value.set('notes', notes);
  value.set('clientNotesLength', String(formTextLength(notes)));
  return value;
}
const success = () => Response.json({ data: { id: 'saved-id', storage_paths: [] } });

test('screenshot text, punctuation, Unicode and long multiline notes survive the actual multipart boundary', async () => {
  for (const notes of [
    'Mens sports\n6*10',
    '1. Size- 38/36/34/40\nCOLOUR - Multicolour\nQuantity - per size 5pcs\nPrice- 200/-to 350/-',
    '₹525 & 50% "cotton" + silk <blue> \\ #1 😃\nहिंदी\r\nNext line\rLast line',
    '₹525 / size 6*10 & रंग 😃\n'.repeat(5000),
  ]) {
    const value = form(notes);
    value.set('remarks', notes);
    const result = await createRequirement(value, reference, async (url, init) => {
      assert.equal(url, '/api/requirements');
      assert.equal(init.headers['X-ReqFlow-Request-ID'], reference);
      const received = await new Request('https://example.test/api/requirements', init).formData();
      assert.equal(formTextLength(received.get('notes')), formTextLength(notes));
      assert.equal(formTextLength(received.get('remarks')), formTextLength(notes));
      assert.equal(matchesFormTextLength(received.get('notes'), Number(received.get('clientNotesLength'))), true);
      return success();
    });
    assert.equal(result.id, 'saved-id');
  }
});

test('a rejected upload reports the original browser error separately without sending notes', async () => {
  const reports = [];
  await assert.rejects(() => createRequirement(form('private notes'), reference, async (url, init) => {
    if (url === '/api/requirements') throw new TypeError('Failed to fetch');
    reports.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  }), /upload connection failed.*Reference:/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].stage, 'send');
  assert.equal(reports[0].status, null);
  assert.equal(reports[0].errorName, 'TypeError');
  assert.equal(reports[0].errorMessage, 'Failed to fetch');
  assert.equal(JSON.stringify(reports).includes('private notes'), false);
});

test('an interrupted response is distinguishable from a request that got no response', async () => {
  let report;
  await assert.rejects(() => createRequirement(form(), reference, async (url, init) => {
    if (url === '/api/requirements') return { status: 201, text: async () => { throw new TypeError('terminated'); } };
    report = JSON.parse(init.body);
    return new Response(null, { status: 204 });
  }), /response was interrupted/);
  assert.equal(report.stage, 'read_response');
  assert.equal(report.status, 201);
});

test('HTTP errors preserve the API error and reference instead of calling them connection failures', async () => {
  const message = `User not found. Reference: ${reference}`;
  await assert.rejects(() => createRequirement(form(), reference, async url => url === '/api/requirements'
    ? Response.json({ error: message }, { status: 404 }) : new Response(null, { status: 204 })), error => {
    assert.equal(error.message, message);
    return true;
  });
});

test('oversized combined attachments are blocked before sending the creation request', async () => {
  const value = form();
  value.set('images', new File([new Uint8Array(MAX_CREATION_BYTES)], 'photo.jpg', { type: 'image/jpeg' }));
  const calls = [];
  await assert.rejects(() => createRequirement(value, reference, async url => {
    calls.push(url);
    return new Response(null, { status: 204 });
  }), /too large/);
  assert.deepEqual(calls, ['/api/diagnostics/requirement-upload']);
});

test('platform HTML 413 and invalid successful responses produce accurate errors', async () => {
  for (const [response, expected] of [
    [new Response('<html>Too large</html>', { status: 413 }), /server size limit/],
    [new Response('<html>Challenge</html>'), /invalid upload response/],
    [Response.json(null), /invalid upload response/],
  ]) {
    await assert.rejects(() => createRequirement(form(), reference, async url => url === '/api/requirements'
      ? response : new Response(null, { status: 204 })), expected);
  }
});

test('failure to deliver diagnostics does not replace the original upload error', async () => {
  await assert.rejects(() => createRequirement(form(), reference, async () => { throw new TypeError('Failed to fetch'); }), /upload connection failed/);
});
