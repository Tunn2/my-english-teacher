import prism from "prism-media";
import type { Readable } from "node:stream";

export const SAMPLE_RATE = 48000;
export const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;

/**
 * Decode a Discord Opus packet stream into raw 16-bit PCM (48 kHz, stereo).
 * `onChunk` sees each decoded chunk as it arrives (used to detect interruptions).
 */
export function opusStreamToPcm(
  opusStream: Readable,
  onChunk?: (pcm: Buffer) => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const decoder = new prism.opus.Decoder({
      rate: SAMPLE_RATE,
      channels: CHANNELS,
      frameSize: 960,
    });
    const chunks: Buffer[] = [];
    decoder.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      onChunk?.(chunk);
    });
    decoder.on("end", () => resolve(Buffer.concat(chunks)));
    decoder.on("error", reject);
    opusStream.on("error", reject);
    opusStream.pipe(decoder);
  });
}

export function pcmDurationSeconds(pcm: Buffer): number {
  return pcm.length / (SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE);
}

/** Wrap raw PCM in a minimal WAV (RIFF) header. */
export function pcmToWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Counts how many milliseconds of real voice (not background noise) a stream
 * of 48 kHz stereo PCM chunks contains. Used to decide when to stop talking
 * because someone interrupted.
 */
export class VoiceMeter {
  voicedMs = 0;
  private readonly threshold: number;

  constructor(rmsThreshold = 700) {
    this.threshold = rmsThreshold;
  }

  /** Feed a decoded chunk (any length); 20 ms frames = 3840 bytes. */
  push(pcm: Buffer) {
    const frameBytes = 3840;
    for (let off = 0; off + frameBytes <= pcm.length; off += frameBytes) {
      let sumSq = 0;
      for (let i = off; i < off + frameBytes; i += 4) {
        const v = (pcm.readInt16LE(i) + pcm.readInt16LE(i + 2)) / 2;
        sumSq += v * v;
      }
      if (Math.sqrt(sumSq / 960) > this.threshold) this.voicedMs += 20;
    }
  }
}
