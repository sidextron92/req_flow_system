// node --test lib/__tests__/form-data.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { formTextLength, matchesFormTextLength } from '../form-data.ts';

async function uploadNotes(notes, expectedLength = formTextLength(notes)) {
  const body = new FormData();
  body.append('notes', notes);
  body.append('clientNotesLength', String(expectedLength));
  body.append('images', new File(['image one'], 'one.jpg', { type: 'image/jpeg' }));
  body.append('images', new File(['image two'], 'two.jpg', { type: 'image/jpeg' }));
  const request = new Request('https://example.test/api/requirements', { method: 'POST', body });
  const received = await request.formData();
  assert.equal(received.getAll('images').length, 2);
  return matchesFormTextLength(received.get('notes'), Number(received.get('clientNotesLength')));
}

test('five newlines reproduce the logged 129-to-134 length mismatch without losing data', async () => {
  const notes = 'x'.repeat(124) + '\n'.repeat(5);
  const body = new FormData();
  body.append('notes', notes);
  const received = await new Request('https://example.test', { method: 'POST', body }).formData();
  assert.equal(notes.length, 129);
  assert.equal(received.get('notes').length, 134);
  assert.equal(formTextLength(received.get('notes')), 129);
  assert.equal(await uploadNotes(notes, notes.length), true);
});

test('multipart uploads accept empty, single-line, multiline, CRLF, mixed and Unicode notes', async () => {
  for (const notes of ['', 'Restock please', 'Category\nQuantity\nPrice', 'Category\r\nPrice',
    'Category\rQuantity\nPrice\r\nRemarks', 'चप्पल 👟\nQuantity - 6 lots\n']) {
    assert.equal(await uploadNotes(notes), true, JSON.stringify(notes));
  }
});

test('already-open clients sending raw LF or CRLF lengths remain supported', async () => {
  for (const notes of ['Category\nPrice\n', 'Category\r\nPrice\r\n']) {
    assert.equal(await uploadNotes(notes, notes.length), true);
  }
});

test('missing or truncated notes still fail the length check', async () => {
  const expected = formTextLength('Category\nQuantity\nPrice');
  assert.equal(await uploadNotes('Category\nQuantity', expected), false);
  assert.equal(await uploadNotes('', expected), false);
  assert.equal(await uploadNotes('short', 10), false);
});
