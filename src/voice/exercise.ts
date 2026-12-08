import type { HeardWord } from "../ai/local-audio.ts";

export type ExerciseKind = "quiz" | "drill" | "shadow";

/** One answered item, for the result card. */
export type ExerciseResult = { label: string; correct: boolean; note?: string };

/** What happened after one answer. */
export type ExerciseReply = {
  correct: boolean;
  /** Spoken (and posted) feedback. */
  feedback: string;
  /** Chat text for this answer; defaults to "✅/❌ **label**: feedback". */
  post?: string;
  /** Same item again (e.g. one retry), instead of moving on. */
  retry?: boolean;
};

/**
 * A spoken exercise for one person (quiz, mistake drill, shadowing). While it
 * runs, the session only listens to that person and routes answers here.
 */
export interface Exercise {
  readonly kind: ExerciseKind;
  /** e.g. "🧩 Quiz" */
  readonly title: string;
  readonly userId: string;
  readonly userName: string;
  readonly results: ExerciseResult[];
  readonly total: number;
  readonly done: boolean;
  readonly score: number;
  /** Chat text shown when it starts (rules, how to stop). */
  intro(): string;
  /** The current question, spoken. */
  question(): string;
  /** The current question, for the chat. */
  questionText(): string;
  /** Handle one spoken answer. `words` carries Whisper's per-word confidence when available. */
  answer(text: string, words?: HeardWord[]): Promise<ExerciseReply>;
  /** Spoken closing line. */
  finalLine(): string;
}
