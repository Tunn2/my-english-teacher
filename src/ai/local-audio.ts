import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WHISPER_BIN = process.env.WHISPER_BIN ?? "whisper-cli";
const WHISPER_MODEL =
  process.env.WHISPER_MODEL ?? join(PROJECT_ROOT, "models", "ggml-large-v3-turbo-q5_0.bin");
const VAD_MODEL =
  process.env.WHISPER_VAD_MODEL ?? join(PROJECT_ROOT, "models", "ggml-silero-v5.1.2.bin");
const SAY_VOICE = process.env.SAY_VOICE ?? "Samantha";
const SAY_RATE = process.env.SAY_RATE ?? "165"; // words per minute; default is ~175

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "english-tutor-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 48 kHz stereo s16le PCM → 16 kHz mono s16le PCM (what Whisper expects). */
function toWhisperPcm(pcm48kStereo: Buffer): Buffer {
  const frames = Math.floor(pcm48kStereo.length / 4);
  const outFrames = Math.floor(frames / 3);
  const out = Buffer.alloc(outFrames * 2);
  for (let i = 0; i < outFrames; i++) {
    // Average the 3 source frames (both channels) → simple low-pass + downmix.
    let sum = 0;
    for (let j = 0; j < 3; j++) {
      const off = (i * 3 + j) * 4;
      sum += pcm48kStereo.readInt16LE(off) + pcm48kStereo.readInt16LE(off + 2);
    }
    out.writeInt16LE(Math.round(sum / 6), i * 2);
  }
  return out;
}

/**
 * How many milliseconds of the clip are louder than background noise.
 * Looks at 20 ms windows of 16 kHz mono PCM.
 */
function voicedMs(mono16k: Buffer, rmsThreshold = 350): number {
  const win = 320; // 20 ms at 16 kHz
  let voiced = 0;
  for (let start = 0; start + win * 2 <= mono16k.length; start += win * 2) {
    let sumSq = 0;
    for (let i = 0; i < win; i++) {
      const v = mono16k.readInt16LE(start + i * 2);
      sumSq += v * v;
    }
    if (Math.sqrt(sumSq / win) > rmsThreshold) voiced++;
  }
  return voiced * 20;
}

/**
 * Phrases Whisper famously invents from silence or noise (learned from
 * video outros). Dropped when the clip had very little real sound.
 */
const HALLUCINATIONS = [
  /^(thank you|thanks)( (so|very) much)?( for watching| for listening)?[.!]?$/i,
  /^(you|bye|bye-bye|okay|so|uh|um|hmm)[.!?]?$/i,
  /subscribe|thanks for watching|see you (in the )?next (video|time)|subtitles by|amara\.org/i,
];

/** Collapse "You can't stop it. You can't stop it. You can't stop it." → once. */
function collapseRepeats(text: string): string {
  const parts = text.match(/[^.!?]+[.!?]*/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  const out: string[] = [];
  for (const p of parts) {
    if (out.length && out[out.length - 1].toLowerCase() === p.toLowerCase()) continue;
    out.push(p);
  }
  return out.join(" ");
}

function wavHeader(dataLength: number, sampleRate: number, channels: number) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataLength, 40);
  return header;
}

/** A heard word and how sure Whisper was about it (0–1). */
export type HeardWord = { word: string; p: number };
export type Heard = { text: string; words: HeardWord[] };

/**
 * Transcribe 48 kHz stereo PCM from Discord with whisper.cpp.
 * `context` (e.g. the tutor's last question) helps Whisper guess short phrases.
 */
export async function transcribeLocal(pcm48kStereo: Buffer, context = ""): Promise<string> {
  return (await transcribeLocalWords(pcm48kStereo, context, false)).text;
}

/**
 * Like transcribeLocal, but with `withWords` also returns each word with
 * Whisper's confidence (used to score pronunciation).
 */
export async function transcribeLocalWords(pcm48kStereo: Buffer, context = "", withWords = true): Promise<Heard> {
  const mono = toWhisperPcm(pcm48kStereo);
  const wav = Buffer.concat([wavHeader(mono.length, 16000, 1), mono]);
  if (process.env.DEBUG_AUDIO === "1") await saveDebugAudio(wav);

  // 1) Cheap loudness check: skip clips that are basically background noise.
  const loudMs = voicedMs(mono);
  if (loudMs < 250) return { text: "", words: [] };

  return withTempDir(async (dir) => {
    const wavPath = join(dir, "speech.wav");
    await writeFile(wavPath, wav);
    const args = [
      "-m", WHISPER_MODEL,
      "-f", wavPath,
      "-l", "en",
      "-nt", // no timestamps
      "-np", // no extra prints
      "-sns", // suppress non-speech tokens like (music)
      // 2) Voice activity detection: only real speech reaches Whisper.
      "--vad", "-vm", VAD_MODEL,
    ];
    // Last ~200 chars of context, phrased as a conversation so Whisper keeps
    // the learner's own wording (including mistakes) rather than "fixing" it.
    if (context) args.push("--prompt", `Tutor: ${context.slice(-200)}\nLearner:`);
    if (withWords) args.push("-ojf", "-of", join(dir, "out"));
    const { stdout } = await run(WHISPER_BIN, args);
    const words = withWords ? parseWords(await readFile(join(dir, "out.json"), "utf8")) : [];
    const text = collapseRepeats(
      stdout
        .replace(/\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]|\((.*?)\)/gi, "")
        .replace(/\s+/g, " ")
        .trim(),
    );
    // 3) Drop classic hallucinations unless the clip clearly had speech in it.
    if (loudMs < 900 && HALLUCINATIONS.some((re) => re.test(text))) {
      console.log(`Ignored likely Whisper hallucination: "${text}" (${loudMs} ms of sound)`);
      return { text: "", words: [] };
    }
    return { text, words };
  });
}

/** Join Whisper's sub-word tokens into words; a word's confidence is its weakest token. */
function parseWords(json: string): HeardWord[] {
  const words: HeardWord[] = [];
  try {
    for (const seg of JSON.parse(json).transcription ?? []) {
      for (const t of seg.tokens ?? []) {
        const text: string = t.text ?? "";
        if (/^\[_.*\]$/.test(text)) continue; // [_BEG_], [_TT_123]
        const clean = text.replace(/[^A-Za-z']/g, "");
        if (/^\s/.test(text) || words.length === 0) {
          if (clean) words.push({ word: clean, p: Number(t.p) || 0 });
        } else if (clean) {
          const last = words[words.length - 1];
          last.word += clean;
          last.p = Math.min(last.p, Number(t.p) || 0);
        }
      }
    }
  } catch (err) {
    console.error("Couldn't read Whisper word timings:", err);
  }
  return words;
}

/** With DEBUG_AUDIO=1, keep what Whisper heard in data/debug-audio/ for checking. */
async function saveDebugAudio(wav: Buffer) {
  const dir = join(PROJECT_ROOT, "data", "debug-audio");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.wav`), wav);
}

/** Find the PCM payload of a WAV file (skips any extra chunks `say` adds). */
function wavData(wav: Buffer): Buffer {
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString("ascii", off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    if (id === "data") return wav.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  throw new Error("No data chunk in WAV produced by `say`");
}

/**
 * Speak text with the macOS `say` command.
 * Returns raw 48 kHz stereo s16le PCM, i.e. StreamType.Raw for @discordjs/voice.
 */
export async function speakLocal(text: string, speedFactor = 1): Promise<Readable> {
  return withTempDir(async (dir) => {
    const outPath = join(dir, "reply.wav");
    await run("say", [
      "-v", SAY_VOICE,
      "-r", String(Math.round(Number(SAY_RATE) * speedFactor)),
      "-o", outPath,
      "--file-format=WAVE",
      "--data-format=LEI16@48000",
      text,
    ]);
    const mono = wavData(await readFile(outPath));
    const stereo = Buffer.alloc(mono.length * 2);
    for (let i = 0; i + 1 < mono.length; i += 2) {
      const s = mono.readInt16LE(i);
      stereo.writeInt16LE(s, i * 2);
      stereo.writeInt16LE(s, i * 2 + 2);
    }
    return Readable.from([stereo]);
  });
}

// ---------------------------------------------------------------------------
// Kokoro: a small neural voice (≈80 MB) that sounds far more human than `say`.
// ---------------------------------------------------------------------------

const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
const KOKORO_VOICE = () => process.env.KOKORO_VOICE ?? "af_heart";
/** 1.0 = Kokoro's normal pace; lower is slower. */
const KOKORO_SPEED = () => Number(process.env.KOKORO_SPEED ?? "1.0") || 1.0;
/** Silence between sentences, in milliseconds. */
const KOKORO_PAUSE_MS = () => Number(process.env.KOKORO_PAUSE_MS ?? "200") || 0;

/** Silence in Discord's format: 48 kHz × 2 channels × 2 bytes = 192 bytes/ms. */
const silence = (ms: number) => Buffer.alloc(ms * 192);

let kokoro: Promise<any> | null = null;
/** Load Kokoro once (downloads ~80 MB on the very first run, then cached). */
export function loadKokoro(): Promise<any> {
  kokoro ??= import("kokoro-js").then(({ KokoroTTS }) =>
    KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: "q8", device: "cpu" }),
  );
  return kokoro;
}

/** Kokoro outputs 24 kHz mono float32 → Discord wants 48 kHz stereo s16le. */
function kokoroToDiscordPcm(samples: Float32Array): Buffer {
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

/** Split into sentences so playback can start after the first one is ready. */
function sentences(text: string): string[] {
  const parts = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [text];
  return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * Speak text with Kokoro. Returns 48 kHz stereo s16le PCM (StreamType.Raw),
 * generated sentence by sentence so the bot starts talking quickly.
 */
export async function speakKokoro(text: string, speedFactor = 1): Promise<Readable> {
  const tts = await loadKokoro();
  const voice = KOKORO_VOICE();
  const speed = KOKORO_SPEED() * speedFactor;
  const pauseMs = Math.round(KOKORO_PAUSE_MS() / Math.min(1, speedFactor)); // slower → longer pauses
  const parts = sentences(text);
  async function* generate() {
    for (let i = 0; i < parts.length; i++) {
      const sentence = parts[i];
      const audio = await tts.generate(sentence, { voice, speed });
      yield kokoroToDiscordPcm(trimSilence(audio.audio as Float32Array));
      if (i < parts.length - 1) {
        // A short breath between sentences; a little longer after a question.
        const ms = /\?["')\]]*$/.test(sentence) ? Math.round(pauseMs * 1.4) : pauseMs;
        yield silence(ms);
      }
    }
  }
  return Readable.from(generate());
}
