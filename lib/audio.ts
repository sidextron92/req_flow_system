/** Encode decoded browser audio as a mono PCM16 WAV, independent of recorder codec. */
export function encodeMonoWav(channels: Float32Array[], sampleRate: number): Blob {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0 || !channels[0].length
    || channels.some(channel => channel.length !== channels[0].length)) {
    throw new Error("The recording contains no usable audio. Please record again.");
  }
  if (channels[0].length / sampleRate < 0.5) throw new Error("The recording is too short. Please record for at least one second.");
  const rate = Math.min(sampleRate, 16000);
  const ratio = sampleRate / rate;
  const length = Math.floor(channels[0].length / ratio);
  const bytes = new ArrayBuffer(44 + length * 2);
  const view = new DataView(bytes);
  const text = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, length * 2, true);
  for (let index = 0; index < length; index++) {
    const start = Math.floor(index * ratio);
    const end = Math.min(channels[0].length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (const channel of channels) for (let sample = start; sample < end; sample++) sum += channel[sample];
    const value = Math.max(-1, Math.min(1, sum / ((end - start) * channels.length)));
    view.setInt16(44 + index * 2, value < 0 ? value * 32768 : value * 32767, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}

export async function normalizeRecordedAudio(recording: Blob): Promise<Blob> {
  if (recording.size < 128) throw new Error("The recording is empty or incomplete. Please record again.");
  const Context = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) throw new Error("This browser cannot process recorded audio. Please try a supported browser.");
  const context = new Context();
  try {
    let decoded: AudioBuffer;
    try { decoded = await context.decodeAudioData(await recording.arrayBuffer()); }
    catch { throw new Error("The recording could not be read. Please record again and wait a moment before stopping."); }
    return encodeMonoWav(Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index)), decoded.sampleRate);
  } finally { await context.close(); }
}
