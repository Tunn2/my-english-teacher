import OpenAI, { toFile } from "openai";
import { Readable } from "node:stream";
import { StreamType } from "@discordjs/voice";
import { type Mode, PROFILE_PROMPT, SUMMARY_PROMPT, systemPrompt } from "./prompts.ts";
import { loadKokoro, speakKokoro, speakLocal, transcribeLocal } from "./local-audio.ts";
import { pcmToWav } from "../voice/audio.ts";

/** "local" = whisper.cpp + macOS `say` (default), "openai" = OpenAI audio API. */
const useOpenAIAudio = () => process.env.AUDIO_PROVIDER === "openai";

const STT_MODEL = process.env.OPENAI_STT_MODEL ?? "gpt-4o-transcribe";
const TTS_MODEL = process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts";
const TTS_VOICE = process.env.OPENAI_TTS_VOICE ?? "alloy";

// The "brain": any OpenAI-compatible chat server. Defaults to local Ollama.
const llmModel = () => process.env.LLM_MODEL ?? "gemma3:12b";
let llmClient: OpenAI | null = null;
const llm = () =>
  (llmClient ??= new OpenAI({
    baseURL: process.env.LLM_BASE_URL ?? "http://localhost:11434/v1",
    apiKey: process.env.LLM_API_KEY ?? "ollama", // Ollama ignores the key
  }));

// Only used when AUDIO_PROVIDER=openai.
let audioClient: OpenAI | null = null;
const openai = () => {
  if (!audioClient) {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error("AUDIO_PROVIDER=openai needs OPENAI_API_KEY in .env");
    }
    audioClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      baseURL: "https://api.openai.com/v1",
    });
  }
  return audioClient;
};

export type Correction = { said: string; better: string; why: string };
export type TutorReply = { reply: string; corrections: Correction[] };
export type Turn = { role: "user" | "assistant"; content: string };

/** Transcribe 48 kHz stereo PCM captured from Discord. */
export async function transcribe(pcm: Buffer, context = ""): Promise<string> {
  if (!useOpenAIAudio()) return transcribeLocal(pcm, context);
  const result = await openai().audio.transcriptions.create({
    model: STT_MODEL,
    file: await toFile(pcmToWav(pcm), "speech.wav", { type: "audio/wav" }),
    language: "en",
  });
  return result.text.trim();
}

/** `memory` is extra system-prompt text, e.g. what we remember about the people present. */
export async function chat(history: Turn[], mode: Mode, memory = ""): Promise<TutorReply> {
  const completion = await llm().chat.completions.create({
    model: llmModel(),
    response_format: { type: "json_object" },
    messages: [{ role: "system", content: systemPrompt(mode) + memory }, ...history],
  });

  const raw = completion.choices[0]?.message?.content || "{}";
  try {
    const parsed = JSON.parse(raw);
    return {
      reply: String(parsed.reply ?? "").trim(),
      corrections: Array.isArray(parsed.corrections)
        ? parsed.corrections.filter((c: any) => c?.said && c?.better)
        : [],
    };
  } catch {
    return { reply: raw, corrections: [] };
  }
}

/** Voice engine when AUDIO_PROVIDER=local: "kokoro" (natural, default) or "say" (macOS). */
const useKokoro = () => (process.env.TTS_ENGINE ?? "kokoro") === "kokoro";

/** Load the models into memory so the first real reply is fast. */
export async function warmUp(): Promise<void> {
  if (!useOpenAIAudio() && useKokoro()) await loadKokoro();
  await llm().chat.completions.create({
    model: llmModel(),
    max_tokens: 1,
    messages: [{ role: "user", content: "hi" }],
  });
}

/** Remove markdown the model sometimes adds, so the voice doesn't read it. */
const forSpeech = (text: string) =>
  text.replace(/[*_`#~]/g, "").replace(/\s+/g, " ").trim();

export type Speech = { stream: Readable; type: StreamType };

/** Returns audio that @discordjs/voice can play without ffmpeg. */
export async function speak(rawText: string, mode: Mode): Promise<Speech> {
  const text = forSpeech(rawText);
  if (!useOpenAIAudio()) {
    const stream = useKokoro() ? await speakKokoro(text) : await speakLocal(text);
    return { stream, type: StreamType.Raw };
  }
  const response = await openai().audio.speech.create({
    model: TTS_MODEL,
    voice: TTS_VOICE,
    input: text,
    response_format: "opus",
    instructions:
      mode === "teacher"
        ? "Speak clearly and a little slowly, like a kind, patient English teacher."
        : "Speak clearly and a little slowly, in a relaxed, friendly, upbeat tone.",
  });
  return { stream: Readable.fromWeb(response.body as any), type: StreamType.OggOpus };
}

export async function summarize(corrections: Correction[]): Promise<string> {
  if (corrections.length === 0) {
    return "No mistakes were recorded this session — great job! Keep practising.";
  }
  const list = corrections
    .map((c) => `- said "${c.said}" → better "${c.better}" (${c.why})`)
    .join("\n");
  const completion = await llm().chat.completions.create({
    model: llmModel(),
    messages: [
      { role: "system", content: SUMMARY_PROMPT },
      { role: "user", content: list },
    ],
  });
  return completion.choices[0]?.message?.content?.trim() ?? "";
}

/** Rewrite a learner's memory notes after a session. Returns the old notes if nothing was said. */
export async function updateProfile(
  name: string,
  oldProfile: string,
  saidToday: string[],
  corrections: Correction[],
): Promise<string> {
  if (saidToday.length === 0) return oldProfile;
  const input = [
    `Learner's name: ${name}`,
    `Current notes:\n${oldProfile.trim() || "(none yet)"}`,
    `What they said today:\n${saidToday.map((s) => `- ${s}`).join("\n")}`,
    `Mistakes today:\n${
      corrections.map((c) => `- "${c.said}" → "${c.better}" (${c.why})`).join("\n") || "(none)"
    }`,
  ].join("\n\n");
  const completion = await llm().chat.completions.create({
    model: llmModel(),
    temperature: 0.2,
    messages: [
      { role: "system", content: PROFILE_PROMPT },
      { role: "user", content: input },
    ],
  });
  return completion.choices[0]?.message?.content?.trim() || oldProfile;
}
