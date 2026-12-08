import { gradeDrill, type Drill } from "../ai/ai.ts";
import { recordDrill } from "../db/store.ts";
import type { Exercise, ExerciseReply, ExerciseResult } from "./exercise.ts";

/**
 * Practise one person's own past mistakes out loud. A wrong answer gets the
 * correct sentence and one more try (just practice, not graded again).
 */
export class DrillRun implements Exercise {
  readonly kind = "drill";
  readonly title = "🔁 Mistake drill";
  readonly userId: string;
  readonly userName: string;
  readonly results: ExerciseResult[] = [];
  private readonly drills: Drill[];
  private index = 0;
  /** Waiting for the learner to repeat the correct sentence after a wrong answer. */
  private repeating = false;

  constructor(userId: string, userName: string, drills: Drill[]) {
    this.userId = userId;
    this.userName = userName;
    this.drills = drills;
  }

  get total() {
    return this.drills.length;
  }

  get score() {
    return this.results.filter((r) => r.correct).length;
  }

  get done() {
    return this.index >= this.drills.length;
  }

  intro(): string {
    return (
      `🔁 **Mistake drill for ${this.userName}:** ${this.total} exercise(s) made from your own past mistakes. ` +
      `Answer out loud! Say "stop the drill" to end early.`
    );
  }

  question(): string {
    return `Number ${this.index + 1}. ${this.drills[this.index].prompt}`;
  }

  questionText(): string {
    return this.drills[this.index].prompt;
  }

  async answer(text: string): Promise<ExerciseReply> {
    const drill = this.drills[this.index];
    if (this.repeating) {
      // Second go after a wrong answer: practice only, then move on.
      this.repeating = false;
      this.index++;
      const better = (await gradeDrill(drill, text)).correct;
      return {
        correct: better,
        feedback: better ? "Yes, that's it!" : "Okay, we'll practise this one again next time.",
        post: `${better ? "👍" : "🔜"} _${better ? "Better!" : "We'll practise this again next time."}_`,
      };
    }
    const { correct, feedback } = await gradeDrill(drill, text);
    recordDrill(drill.ids, correct);
    this.results.push({ label: drill.target, correct, note: correct ? undefined : drill.tip || undefined });
    if (correct) {
      this.index++;
      return { correct, feedback, post: `✅ **${drill.target}**: ${feedback}` };
    }
    this.repeating = true;
    const tip = drill.tip ? ` ${drill.tip}.` : "";
    return {
      correct,
      feedback: `${feedback}${tip} Now you say it: ${drill.target}`,
      post: `❌ We say: **${drill.target}**${drill.tip ? `\n💡 ${drill.tip}` : ""}\n🎙 _Say it once more._`,
      retry: true,
    };
  }

  finalLine(): string {
    const { score, total } = this;
    const praise =
      score === total
        ? "You fixed every one, excellent!"
        : score >= total / 2
          ? "Good job, the rest will come back next time."
          : "These are tricky, we'll keep practising them.";
    return `That's the end of the drill, ${this.userName}. You got ${score} out of ${total} right. ${praise} Let's keep talking!`;
  }
}
