import { gradeQuizAnswer, type QuizKind } from "../ai/ai.ts";
import { recordQuizResult, type Vocab } from "../db/store.ts";
import type { Exercise, ExerciseReply, ExerciseResult } from "./exercise.ts";

type Item = { vocab: Vocab; kind: QuizKind };

/** One spoken vocabulary quiz for one person. */
export class QuizRun implements Exercise {
  readonly kind = "quiz";
  readonly title = "🧩 Quiz";
  readonly userId: string;
  readonly userName: string;
  readonly results: ExerciseResult[] = [];
  private readonly items: Item[];
  private index = 0;

  constructor(userId: string, userName: string, words: Vocab[]) {
    this.userId = userId;
    this.userName = userName;
    // Alternate question types; brand-new words (box 1) start with "recall".
    this.items = words.map((vocab, i) => ({
      vocab,
      kind: (vocab.box <= 1 ? i % 2 === 0 : i % 2 === 1) ? "recall" : "use",
    }));
  }

  get total() {
    return this.items.length;
  }

  get score() {
    return this.results.filter((r) => r.correct).length;
  }

  get done() {
    return this.index >= this.items.length;
  }

  intro(): string {
    return `🧩 **Quiz for ${this.userName}:** ${this.total} question(s). Answer out loud! Say "stop the quiz" to end early.`;
  }

  questionText(): string {
    return this.question().replace(/^Question \d+ of \d+\. /, "");
  }

  /** The question to speak for the current item. */
  question(): string {
    const { vocab, kind } = this.items[this.index];
    const n = `Question ${this.index + 1} of ${this.total}.`;
    return kind === "recall"
      ? `${n} Which word or phrase means: ${vocab.meaning_en}?`
      : `${n} Please make a sentence with "${vocab.phrase}".`;
  }

  /** Grade a spoken answer and move to the next item. */
  async answer(text: string): Promise<ExerciseReply> {
    const { vocab, kind } = this.items[this.index];
    const { correct, feedback } = await gradeQuizAnswer(kind, vocab.phrase, vocab.meaning_en, text);
    recordQuizResult(vocab.id, correct);
    this.results.push({ label: vocab.phrase, correct });
    this.index++;
    return { correct, feedback, post: `${correct ? "✅" : "❌"} **${vocab.phrase}**: ${feedback}` };
  }

  /** Spoken closing line. */
  finalLine(): string {
    const { score, total } = this;
    const praise =
      score === total ? "Perfect score, amazing!" : score >= total / 2 ? "Nice work!" : "Good effort, these words will come back soon.";
    return `That's the end of the quiz, ${this.userName}. You got ${score} out of ${total}. ${praise} Let's keep talking!`;
  }
}
