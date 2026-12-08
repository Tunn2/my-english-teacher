import OpenAI, { toFile } from "openai";
import { Readable } from "node:stream";
import { StreamType } from "@discordjs/voice";
import {
  type Mode,
  PROFILE_PROMPT,
  ASSESS_PROMPT,
  DRILL_GRADE_PROMPT,
  DRILL_PROMPT,
  learnPrompt,
  roadmapPrompt,
  phrasesPrompt,
  QUIZ_GRADE_PROMPT,
  SUMMARY_PROMPT,
  systemPrompt,
  vocabPrompt,
} from "./prompts.ts";
import { SCENARIOS, type Scenario } from "./scenarios.ts";
import type { Assessment, DrillCandidate, NewWeek, StepKind } from "../db/store.ts";
import type { PlacementAnswer } from "../voice/placement.ts";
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
export type VocabItem = {
  phrase: string;
  meaning_en: string;
  meaning_native: string;
  example: string;
};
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

/**
 * Ask the model for JSON. Ollama occasionally cuts an answer off mid-way, which
 * leaves broken JSON, so try once more before giving up (json = null).
 */
async function chatJson(messages: OpenAI.ChatCompletionMessageParam[], temperature?: number) {
  let raw = "{}";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const completion = await llm().chat.completions.create({
      model: llmModel(),
      response_format: { type: "json_object" },
      ...(temperature === undefined ? {} : { temperature }),
      messages,
    });
    raw = completion.choices[0]?.message?.content || "{}";
    try {
      return { raw, json: JSON.parse(raw) as any };
    } catch {
      if (attempt === 1) console.warn(`Model returned broken JSON (${raw.length} chars), retrying…`);
    }
  }
  return { raw, json: null };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * `memory` is extra system-prompt text, e.g. what we remember about the people present.
 * `scenario` turns on role-play.
 */
export async function chat(
  history: Turn[],
  mode: Mode,
  memory = "",
  scenario: Scenario | null = null,
): Promise<TutorReply> {
  const { raw, json } = await chatJson([
    { role: "system", content: systemPrompt(mode, scenario) + memory },
    ...history,
  ]);
  if (!json) return { reply: raw, corrections: [] };
  return {
    reply: str(json.reply),
    corrections: Array.isArray(json.corrections)
      ? json.corrections.filter(
          (c: any) => c?.said && c?.better && words(c.said).join(" ") !== words(c.better).join(" "),
        )
      : [],
  };
}

/**
 * Words worth saving to the learner's notebook from one thing they said
 * (a word they described but didn't know, or a wrong word form).
 */
export async function extractVocab(learnerText: string): Promise<VocabItem[]> {
  const { json } = await chatJson(
    [
      { role: "system", content: vocabPrompt() },
      { role: "user", content: `Learner said: "${learnerText}"` },
    ],
    0.2,
  );
  if (!Array.isArray(json?.vocab)) return [];
  const said = ` ${words(learnerText).join(" ")} `;
  return json.vocab
    .map((v: any) => ({
      phrase: str(v?.phrase),
      meaning_en: str(v?.meaning_en),
      meaning_native: str(v?.meaning_native),
      example: str(v?.example),
    }))
    .filter(
      (v: VocabItem) =>
        v.phrase &&
        v.meaning_en &&
        v.phrase.length <= 40 &&
        // They already used this exact word/phrase, so they know it ("give").
        !said.includes(` ${words(v.phrase).join(" ")} `),
    )
    .slice(0, 2);
}

/** A useful phrase from a role-play; same shape as a notebook word. */
export type Phrase = VocabItem;

/** Remove blanks the model sometimes adds: "It's been [time period]" → "It's been", "I've been feeling..." → "I've been feeling". */
const cleanPhrase = (p: string) =>
  p
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\.{2,}|…/g, " ")
    .replace(/\s+([?!.,])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const toVocabItems = (list: unknown, max: number): VocabItem[] =>
  Array.isArray(list)
    ? list
        .map((v: any) => ({
          phrase: cleanPhrase(str(v?.phrase)),
          meaning_en: str(v?.meaning_en),
          meaning_native: str(v?.meaning_native),
          example: str(v?.example),
        }))
        .filter((v) => v.phrase && v.meaning_en && v.phrase.length <= 60)
        .slice(0, max)
    : [];

/** Useful phrases for a role-play situation, tailored to what the learner said. */
export async function scenarioPhrases(scenario: Scenario, learnerLines: string[]): Promise<Phrase[]> {
  const { json } = await chatJson(
    [
      { role: "system", content: phrasesPrompt(scenario) },
      {
        role: "user",
        content: learnerLines.length
          ? learnerLines.map((l) => `- ${l}`).join("\n")
          : "(the learner didn't say much)",
      },
    ],
    0.3,
  );
  return toVocabItems(json?.phrases, 8);
}

/** Starter words for a topic, matched to the learner's level and skipping words they already have. */
export async function learnWords(
  topic: string,
  count: number,
  profile: string,
  known: string[],
): Promise<VocabItem[]> {
  const { json } = await chatJson(
    [
      { role: "system", content: learnPrompt(topic, count, profile, known) },
      { role: "user", content: `Give me ${count} words about: ${topic}` },
    ],
    0.5,
  );
  const knownSet = new Set(known.map((k) => k.toLowerCase()));
  return toVocabItems(json?.words, count).filter((w) => !knownSet.has(w.phrase.toLowerCase()));
}

export type QuizKind = "recall" | "use";

const words = (t: string) =>
  t.toLowerCase().replace(/[^a-z' ]/g, " ").split(/\s+/).filter(Boolean);

/** Edit distance, for tolerating speech-recognition misspellings ("nervus"). */
function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/** Same word, allowing small misspellings and endings (nervous ≈ nervus, nervously). */
function sameWord(heard: string, target: string): boolean {
  if (heard === target) return true;
  if (target.length >= 4 && heard.startsWith(target)) return true; // nervously, looked
  return editDistance(heard, target) <= Math.max(1, Math.floor(target.length / 4));
}

/** Did the learner say the target word/phrase (in order, tolerating ASR slips)? */
export function saidTarget(answer: string, target: string): boolean {
  const a = words(answer);
  const t = words(target);
  if (t.length === 0) return false;
  for (let i = 0; i + t.length <= a.length; i++) {
    if (t.every((w, k) => sameWord(a[i + k], w))) return true;
  }
  return false;
}

/** Grade a spoken quiz answer. */
export async function gradeQuizAnswer(
  kind: QuizKind,
  target: string,
  meaning: string,
  answer: string,
): Promise<{ correct: boolean; feedback: string }> {
  // If the target was clearly said (and, for "use", inside a real sentence),
  // it's correct; the model only writes friendly feedback / a grammar tip.
  const said = saidTarget(answer, target) && (kind === "recall" || words(answer).length >= 3);
  const { json } = await chatJson(
    [
      { role: "system", content: QUIZ_GRADE_PROMPT },
      {
        role: "user",
        content:
          `Question type: ${kind}\nTarget word/phrase: "${target}"\nMeaning: ${meaning}\nLearner's spoken answer: "${answer}"` +
          (said
            ? `\nThe answer IS CORRECT (the target was used). Set "correct": true. Praise briefly; if the sentence has a grammar slip, give the corrected sentence as a tip.`
            : ""),
      },
    ],
    0,
  );
  return {
    correct: said || json?.correct === true,
    feedback: str(json?.feedback) || (json?.correct ? "Correct, well done!" : `The answer was: ${target}.`),
  };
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
/** `speedFactor` < 1 speaks slower (e.g. 0.8 after "slower please"). */
export async function speak(rawText: string, mode: Mode, speedFactor = 1): Promise<Speech> {
  const text = forSpeech(rawText);
  if (!useOpenAIAudio()) {
    const stream = useKokoro()
      ? await speakKokoro(text, speedFactor)
      : await speakLocal(text, speedFactor);
    return { stream, type: StreamType.Raw };
  }
  const response = await openai().audio.speech.create({
    model: TTS_MODEL,
    voice: TTS_VOICE,
    input: text,
    response_format: "opus",
    speed: speedFactor,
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

// ---- placement test & roadmap ---------------------------------------------

const clampScore = (v: unknown) => Math.max(1, Math.min(5, Math.round(Number(v) || 1)));
const strList = (v: unknown, max: number) =>
  Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, max) : [];

/** Estimate a learner's level from their placement-test answers. */
export async function assessLevel(answers: PlacementAnswer[], endedEarly: boolean): Promise<Assessment> {
  const items = answers
    .map(
      ({ question: q, answer }, i) =>
        `${i + 1}. [${q.skill}; target ${q.band}]` +
        (q.passage ? `\n   Text read aloud: "${q.passage}"` : "") +
        `\n   Question: ${q.ask}` +
        (q.answer ? `\n   Correct answer: ${q.answer}` : "") +
        `\n   Learner's answer: "${answer || "(no answer)"}"`,
    )
    .join("\n\n");
  const { json } = await chatJson(
    [
      { role: "system", content: ASSESS_PROMPT },
      {
        role: "user",
        content: items + (endedEarly ? "\n\n(The test stopped early: the last questions were too hard for the learner.)" : ""),
      },
    ],
    0.2,
  );
  const level = str(json?.level).toUpperCase().match(/^(A1|A2|B1|B2|C1|C2)\+?$/)?.[0] ?? "A2";
  return {
    level,
    scores: {
      speaking: clampScore(json?.scores?.speaking),
      grammar: clampScore(json?.scores?.grammar),
      vocabulary: clampScore(json?.scores?.vocabulary),
      listening: clampScore(json?.scores?.listening),
    },
    strengths: strList(json?.strengths, 3),
    weaknesses: strList(json?.weaknesses, 4),
    summary: str(json?.summary),
  };
}

const STEP_KINDS: StepKind[] = ["learn", "scenario", "quiz", "talk"];

/** A 4-week plan made only of steps the bot can actually run. */
export async function buildRoadmap(a: Assessment): Promise<NewWeek[]> {
  const ids = SCENARIOS.map((s) => s.id);
  const { json } = await chatJson(
    [
      { role: "system", content: roadmapPrompt(ids) },
      {
        role: "user",
        content:
          `Level: ${a.level}\nScores (1-5): ${JSON.stringify(a.scores)}\n` +
          `Strengths: ${a.strengths.join("; ")}\nWeaknesses: ${a.weaknesses.join("; ")}`,
      },
    ],
    0.4,
  );
  const weeks: NewWeek[] = (Array.isArray(json?.weeks) ? json.weeks : [])
    .slice(0, 4)
    .map((w: any, i: number) => ({
      title: str(w?.title).replace(/^(week\s*\d+\s*[:\-–]\s*)+/i, "").trim() || `Week ${i + 1}`,
      steps: (Array.isArray(w?.steps) ? w.steps : [])
        .map((st: any) => ({
          kind: STEP_KINDS.includes(st?.kind) ? (st.kind as StepKind) : "talk",
          target: str(st?.target),
          description: str(st?.description),
        }))
        // A role-play must be one we actually have; otherwise make it a conversation.
        .map((st: NewWeek["steps"][number]) =>
          st.kind === "scenario" && !ids.includes(st.target) ? { ...st, kind: "talk" as StepKind } : st,
        )
        .filter((st: NewWeek["steps"][number]) => st.description)
        .slice(0, 5),
    }))
    .filter((w: NewWeek) => w.steps.length);
  return weeks;
}

// ---- mistake drill -------------------------------------------------------------

export type Drill = { ids: number[]; type: "fix" | "use"; prompt: string; target: string; key: string; tip: string };

/** Turn saved mistakes into up to `n` spoken drills. */
export async function makeDrills(mistakes: DrillCandidate[], n: number): Promise<Drill[]> {
  const list = mistakes
    .map((m, i) => `${i + 1}. said: "${m.said}" → better: "${m.better}"${m.why ? ` (${m.why})` : ""}${m.times > 1 ? ` [made ${m.times}×]` : ""}`)
    .join("\n");
  const { json } = await chatJson(
    [
      { role: "system", content: DRILL_PROMPT },
      { role: "user", content: `Make ${n} drills from these mistakes:\n${list}` },
    ],
    0.3,
  );
  if (!Array.isArray(json?.drills)) return [];
  return json.drills
    .map((d: any): Drill => ({
      // The model numbers mistakes from 1; map back to correction ids.
      ids: (Array.isArray(d?.ids) ? d.ids : [])
        .flatMap((i: unknown) => mistakes[Number(i) - 1]?.ids ?? []),
      type: d?.type === "use" ? "use" : "fix",
      prompt: str(d?.prompt),
      target: str(d?.target),
      key: str(d?.key),
      tip: str(d?.tip),
    }))
    .filter((d: Drill) => d.prompt && d.target && d.key)
    .slice(0, n);
}

/** Grade a spoken drill answer: correct if the key form was said, otherwise ask the model. */
export async function gradeDrill(drill: Drill, answer: string): Promise<{ correct: boolean; feedback: string }> {
  const said = saidTarget(answer, drill.key);
  const { json } = await chatJson(
    [
      { role: "system", content: DRILL_GRADE_PROMPT },
      {
        role: "user",
        content:
          `Drill: ${drill.prompt}\nCorrect sentence: ${drill.target}\nKey form: "${drill.key}"\nLearner's spoken answer: "${answer}"` +
          (said ? `\nThe key form WAS used. Set "correct": true and praise briefly.` : ""),
      },
    ],
    0,
  );
  return {
    correct: said || json?.correct === true,
    feedback: str(json?.feedback) || (said ? "Correct, well done!" : `We say: ${drill.target}.`),
  };
}

