import { alignWords, soundTip, type ShadowSentence, type WordCheck } from "../ai/ai.ts";
import type { HeardWord } from "../ai/local-audio.ts";
import { addProblemWords } from "../db/store.ts";
import type { Exercise, ExerciseReply, ExerciseResult } from "./exercise.ts";

/** Score (0–1) that counts as clear. */
const CLEAR = 0.9;

/** "I [think→sink] this" style line for the chat. */
export function markWords(checks: WordCheck[]): string {
  return checks
    .map((c) =>
      c.status === "ok"
        ? c.word
        : c.status === "heard-as"
          ? `**${c.word}** _(heard "${c.heard}")_`
          : c.status === "unclear"
            ? `**${c.word}** _(unclear)_`
            : `~~${c.word}~~ _(missing)_`,
    )
    .join(" ");
}

/** What to say about the problem words. */
function problemLine(checks: WordCheck[]): string {
  const bad = checks.filter((c) => c.status !== "ok").slice(0, 3);
  const parts = bad.map((c) =>
    c.status === "heard-as"
      ? `I heard ${c.heard} instead of ${c.word}`
      : c.status === "missing"
        ? `I didn't hear ${c.word}`
        : `${c.word} wasn't very clear`,
  );
  return parts.join(", and ") + ".";
}

/**
 * Pronunciation practice: the tutor says a sentence, the learner repeats it,
 * and we check word by word whether speech recognition understood it.
 * One retry per sentence.
 */
export class ShadowRun implements Exercise {
  readonly kind = "shadow";
  readonly title = "🎙 Shadowing";
  readonly userId: string;
  readonly userName: string;
  readonly results: ExerciseResult[] = [];
  private readonly sentences: ShadowSentence[];
  private index = 0;
  private tries = 0;
  private best = 0;

  constructor(userId: string, userName: string, sentences: ShadowSentence[]) {
    this.userId = userId;
    this.userName = userName;
    this.sentences = sentences;
  }

  get total() {
    return this.sentences.length;
  }

  /** Sentences said clearly (≥ 90 %). */
  get score() {
    return this.results.filter((r) => r.correct).length;
  }

  get done() {
    return this.index >= this.sentences.length;
  }

  intro(): string {
    return (
      `🎙 **Shadowing for ${this.userName}:** I say a sentence, you repeat it as clearly as you can. ` +
      `${this.total} sentences. Say "stop the practice" to end early.\n` +
      `_The score shows how well speech recognition understood you; it's a guide, not a full accent check._`
    );
  }

  question(): string {
    return `Repeat after me. ${this.sentences[this.index].text}`;
  }

  questionText(): string {
    const s = this.sentences[this.index];
    return `🔊 ${s.text}${s.focus.length ? `\n_Focus: ${s.focus.join(", ")}_` : ""}`;
  }

  async answer(text: string, words: HeardWord[] = []): Promise<ExerciseReply> {
    const s = this.sentences[this.index];
    const { checks, score } = alignWords(s.text, text, words);
    const pct = Math.round(score * 100);
    this.tries++;
    this.best = Math.max(this.best, score);
    const marked = markWords(checks);
    // Remember every word that wasn't clear (even if the retry goes well).
    const problems = checks.filter((c) => c.status !== "ok");
    addProblemWords(this.userId, problems.map((c) => ({ word: c.word, heard: c.heard ?? "" })));

    // Not clear yet, first try: say what went wrong and try again.
    if (score < CLEAR && this.tries === 1) {
      // A tip for the first word that wasn't clear (missing words: no tip, just say it).
      const first = checks.find((c) => c.status === "heard-as" || c.status === "unclear");
      const tip = first ? soundTip(first.word) : "";
      return {
        correct: false,
        feedback: `${problemLine(checks)}${tip ? ` ${tip}` : ""} Try again: ${s.text}`,
        post: `🟠 **${pct}%** ${marked}${tip ? `\n💡 ${tip}` : ""}\n🎙 _Try once more._`,
        retry: true,
      };
    }

    // Done with this sentence.
    const bestPct = Math.round(this.best * 100);
    const clear = this.best >= CLEAR;
    this.results.push({
      label: `${bestPct}% · ${s.text}`,
      correct: clear,
      note: problems.length ? `practise: ${problems.map((c) => c.word).slice(0, 3).join(", ")}` : undefined,
    });
    this.index++;
    this.tries = 0;
    this.best = 0;

    const feedback =
      score >= CLEAR
        ? ["Very clear!", "Great, I understood every word.", "Perfect!", "Nice and clear!"][this.index % 4]
        : `Better. ${problemLine(checks)} We'll practise that again.`;
    return { correct: clear, feedback, post: `${score >= CLEAR ? "🟢" : "🟠"} **${pct}%** ${marked}` };
  }

  finalLine(): string {
    const { score, total } = this;
    return (
      `That's the end of shadowing, ${this.userName}. ${score} out of ${total} sentences were very clear. ` +
      (score === total ? "Excellent pronunciation!" : "Practising the hard words a little every day really helps.") +
      " Let's keep talking!"
    );
  }
}
