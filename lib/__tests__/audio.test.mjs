// Run with Node 22.18+ / Node 24+: node --test lib/__tests__/audio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeMonoWav, normalizeRecordedAudio } from '../audio.ts';
import { detectAudioMime, transcribeAudio, TranscriptionError } from '../transcribe.ts';

test('WAV output is a complete PCM16 mono container with correct resampling', async () => {
  const channel = new Float32Array(48000).fill(0.5);
  const wav = encodeMonoWav([channel], 48000);
  const bytes = Buffer.from(await wav.arrayBuffer());
  assert.equal(wav.type, 'audio/wav');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
  assert.equal(bytes.readUInt16LE(20), 1);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 16000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.readUInt32LE(40), 32000);
  assert.equal(bytes.length, 32044);
  assert.equal(bytes.readInt16LE(44), 16383);
});

test('stereo mixing, clipping and lower sample rates are handled correctly', async () => {
  const mixed = Buffer.from(await encodeMonoWav([new Float32Array(8000).fill(1), new Float32Array(8000).fill(-1)], 8000).arrayBuffer());
  assert.equal(mixed.readUInt32LE(24), 8000);
  assert.equal(mixed.readInt16LE(44), 0);
  const clipped = Buffer.from(await encodeMonoWav([new Float32Array(8000).fill(-2)], 8000).arrayBuffer());
  assert.equal(clipped.readInt16LE(44), -32768);
});

test('empty, mismatched and very short audio is rejected before upload', async () => {
  assert.throws(() => encodeMonoWav([], 16000), /no usable audio/);
  assert.throws(() => encodeMonoWav([new Float32Array(16000), new Float32Array(10)], 16000), /no usable audio/);
  assert.throws(() => encodeMonoWav([new Float32Array(100)], 16000), /too short/);
  await assert.rejects(() => normalizeRecordedAudio(new Blob([])), /empty or incomplete/);
});

test('browser recordings are decoded and re-encoded, not just relabelled', async t => {
  let decoded = false;
  let closed = false;
  const previous = globalThis.window;
  globalThis.window = { AudioContext: class {
    async decodeAudioData(bytes) {
      assert.equal(bytes.byteLength, 256); decoded = true;
      return { numberOfChannels: 1, sampleRate: 16000, getChannelData: () => new Float32Array(16000).fill(0.2) };
    }
    async close() { closed = true; }
  } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const wav = await normalizeRecordedAudio(new Blob([new Uint8Array(256)], { type: 'audio/mp4' }));
  assert.ok(decoded && closed);
  assert.equal(detectAudioMime(Buffer.from(await wav.arrayBuffer()), 'audio/mp4'), 'audio/wav');
});

test('corrupt browser audio has an actionable error and releases the decoder', async t => {
  let closed = false;
  const previous = globalThis.window;
  globalThis.window = { AudioContext: class {
    async decodeAudioData() { throw new Error('corrupt container'); }
    async close() { closed = true; }
  } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  await assert.rejects(() => normalizeRecordedAudio(new Blob([new Uint8Array(256)])), /recording could not be read/);
  assert.ok(closed);
});

test('server detects actual audio containers despite incorrect browser MIME labels', async () => {
  const wav = Buffer.from(await encodeMonoWav([new Float32Array(16000)], 16000).arrayBuffer());
  assert.equal(detectAudioMime(wav, 'audio/webm;codecs=opus'), 'audio/wav');
  for (const [header, offset, expected] of [['OggS', 0, 'audio/ogg'], ['ftyp', 4, 'audio/mp4'], ['ID3', 0, 'audio/mpeg']]) {
    const bytes = Buffer.alloc(256); bytes.write(header, offset);
    assert.equal(detectAudioMime(bytes, 'application/octet-stream'), expected);
  }
  const webm = Buffer.alloc(256); webm.writeUInt32BE(0x1a45dfa3);
  assert.equal(detectAudioMime(webm, 'audio/mp4'), 'audio/webm');
  assert.throws(() => detectAudioMime(Buffer.alloc(256), 'audio/webm'), /format could not be read/);
});

test('Deepgram receives normalized audio headers and returns the transcript', async t => {
  const previousKey = process.env.DEEPGRAM_API_KEY;
  process.env.DEEPGRAM_API_KEY = 'test-key';
  t.after(() => { if (previousKey === undefined) delete process.env.DEEPGRAM_API_KEY; else process.env.DEEPGRAM_API_KEY = previousKey; });
  const wav = Buffer.from(await encodeMonoWav([new Float32Array(16000)], 16000).arrayBuffer());
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /language=hi/);
    assert.equal(options.headers['Content-Type'], 'audio/wav');
    assert.equal(options.body.byteLength, wav.length);
    return Response.json({ results: { channels: [{ alternatives: [{ transcript: 'CDL remarks' }] }] } });
  });
  assert.equal(await transcribeAudio(wav, 'audio/mp4'), 'CDL remarks');
});

test('Deepgram decoder failures become actionable 422 errors rather than raw vendor JSON', async t => {
  const previousKey = process.env.DEEPGRAM_API_KEY;
  process.env.DEEPGRAM_API_KEY = 'test-key';
  t.after(() => { if (previousKey === undefined) delete process.env.DEEPGRAM_API_KEY; else process.env.DEEPGRAM_API_KEY = previousKey; });
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => Response.json({ err_msg: 'corrupt or unsupported data' }, { status: 400 }));
  const wav = Buffer.from(await encodeMonoWav([new Float32Array(16000)], 16000).arrayBuffer());
  await assert.rejects(() => transcribeAudio(wav, 'audio/wav'), error => error instanceof TranscriptionError && error.status === 422 && /record again/.test(error.message) && !error.message.includes('err_msg'));
});
