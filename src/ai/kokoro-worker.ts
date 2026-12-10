/**
 * Kokoro runs here, in a worker thread, not on the main thread.
 *
 * Generating a sentence keeps the CPU busy for up to a few seconds. On the main
 * thread that froze the Discord audio player (it must send a packet every 20 ms),
 * so words were dropped in the middle of the sentence that was playing.
 */
import { parentPort } from "node:worker_threads";

export type KokoroRequest = { id: number; text: string; voice: string; speed: number };
export type KokoroResponse =
  | { id: number; ok: true; pcm: ArrayBuffer }
  | { id: number; ok: false; error: string };

const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

/** Load Kokoro once (downloads ~80 MB on the very first run, then cached). */
const tts = import("kokoro-js").then(({ KokoroTTS }) =>
  KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: "q8", device: "cpu" }),
);

/**
 * Kokoro pads each clip with ~0.3 s of silence before and ~0.5 s after.
 * Trim it (keeping a small margin so soft sounds aren't clipped), so the
 * gap between sentences is just the pause we choose.
 */
function trimSilence(samples: Float32Array, threshold = 0.01, marginMs = 40): Float32Array {
  const margin = Math.round((24000 * marginMs) / 1000); // Kokoro is 24 kHz
  let start = 0;
  let end = samples.length - 1;
  while (start < samples.length && Math.abs(samples[start]) < threshold) start++;
  while (end > start && Math.abs(samples[end]) < threshold) end--;
  if (start >= end) return samples;
  return samples.subarray(Math.max(0, start - margin), Math.min(samples.length, end + 1 + margin));
}

/** Kokoro outputs 24 kHz mono float32 → Discord wants 48 kHz stereo s16le. */
function toDiscordPcm(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length * 2 * 2 * 2); // 2× rate, 2 ch, 2 bytes
  const toInt = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    const b = i + 1 < samples.length ? samples[i + 1] : a;
    const s1 = toInt(a);
    const s2 = toInt((a + b) / 2); // linear interpolation for the in-between sample
    const off = i * 8;
    out.writeInt16LE(s1, off);
    out.writeInt16LE(s1, off + 2);
    out.writeInt16LE(s2, off + 4);
    out.writeInt16LE(s2, off + 6);
  }
  return out;
}

// One sentence at a time: running two generations at once only makes both slower.
let queue: Promise<void> = Promise.resolve();

parentPort!.on("message", (req: KokoroRequest | { warmUp: true }) => {
  if ("warmUp" in req) {
    queue = queue.then(() => tts.then(() => parentPort!.postMessage({ ready: true })));
    return;
  }
  queue = queue.then(async () => {
    let res: KokoroResponse;
    let transfer: ArrayBuffer[] = [];
    try {
      // KOKORO_VOICE comes from .env as a plain string; Kokoro reports an unknown voice itself.
      const voice = req.voice as Parameters<Awaited<typeof tts>["generate"]>[1] extends { voice?: infer V } ? V : never;
      const audio = await (await tts).generate(req.text, { voice, speed: req.speed });
      const pcm = toDiscordPcm(trimSilence(audio.audio as Float32Array));
      // Copy into a buffer we own, so it can be moved (not copied) to the main thread.
      const owned = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer;
      res = { id: req.id, ok: true, pcm: owned };
      transfer = [owned];
    } catch (err) {
      res = { id: req.id, ok: false, error: err instanceof Error ? err.stack ?? err.message : String(err) };
    }
    parentPort!.postMessage(res, transfer);
  });
});
