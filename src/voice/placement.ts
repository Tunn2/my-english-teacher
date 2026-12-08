/**
 * Spoken placement test: questions get harder step by step, from A1 to C1.
 * Two listening tasks check understanding (the tutor reads a short text first).
 */
type Question = {
  /** What this question checks, for the assessor. */
  skill: string;
  /** Rough CEFR band the question targets. */
  band: string;
  /** Spoken by the tutor. */
  ask: string;
  /** Listening tasks only: the text read aloud before the question, and the right answer. */
  passage?: string;
  answer?: string;
};

export const QUESTIONS: Question[] = [
  {
    skill: "speaking: basic personal information",
    band: "A1",
    ask: "Let's start easy. Please introduce yourself. What's your name, where are you from, and what do you do?",
  },
  {
    skill: "speaking: present simple, daily routine",
    band: "A2",
    ask: "Tell me about a normal day for you, from morning to evening.",
  },
  {
    skill: "speaking: past simple, telling a story",
    band: "A2",
    ask: "What did you do last weekend? Tell me as much as you can.",
  },
  {
    skill: "listening: simple details",
    band: "A2",
    passage:
      "Listen carefully. Anna works in a small bakery. She starts work at six in the morning, so she gets up at five. After work, she likes to go swimming.",
    ask: "Question: what time does Anna get up, and what does she do after work?",
    answer: "She gets up at five (5 a.m.). After work she goes swimming.",
  },
  {
    skill: "speaking: future plans",
    band: "B1",
    ask: "What are your plans for the next year? What do you hope to do?",
  },
  {
    skill: "speaking: describing places, giving reasons",
    band: "B1",
    ask: "Describe your favourite place in your city, and explain why you like it.",
  },
  {
    skill: "speaking: opinions with reasons",
    band: "B1-B2",
    ask: "Do you think it's better to work from home or in an office? Why?",
  },
  {
    skill: "listening: main idea and reasons",
    band: "B2",
    passage:
      "Listen carefully. Many cities are now turning car lanes into bike paths. Supporters say it reduces pollution and makes people healthier, but some shop owners worry that fewer drivers will mean fewer customers. So far, studies show that shops near new bike paths often earn about the same, or even more.",
    ask: "Question: why are some shop owners worried, and what do the studies show?",
    answer:
      "They worry fewer drivers means fewer customers. Studies show shops near bike paths earn about the same or even more.",
  },
  {
    skill: "speaking: hypotheticals (second conditional)",
    band: "B2",
    ask: "If you could live in any country for one year, where would you go, and what would you do there?",
  },
  {
    skill: "speaking: abstract discussion, pros and cons",
    band: "B2-C1",
    ask: "Last question. What are the advantages and disadvantages of social media for young people?",
  },
];

export type PlacementAnswer = { question: Question; answer: string };

/** One placement test for one person. */
export class PlacementTest {
  readonly userId: string;
  readonly userName: string;
  readonly answers: PlacementAnswer[] = [];
  private index = 0;
  /** Very short answers in a row on open questions → the test is getting too hard. */
  private struggling = 0;

  constructor(userId: string, userName: string) {
    this.userId = userId;
    this.userName = userName;
  }

  get total() {
    return QUESTIONS.length;
  }

  get number() {
    return this.index + 1;
  }

  get done() {
    return this.index >= QUESTIONS.length || this.struggling >= 2;
  }

  /** Stopped early because the questions became too hard. */
  get endedEarly() {
    return this.struggling >= 2 && this.index < QUESTIONS.length;
  }

  /** What the tutor says for the current question (passage first for listening). */
  question(): string {
    const q = QUESTIONS[this.index];
    return q.passage ? `${q.passage} ... ${q.ask}` : q.ask;
  }

  /** The question as shown in the text channel (listening text stays hidden). */
  questionText(): string {
    const q = QUESTIONS[this.index];
    return q.passage ? `🎧 _Listening task: listen to the short text._ ${q.ask}` : q.ask;
  }

  answer(text: string) {
    const q = QUESTIONS[this.index];
    this.answers.push({ question: q, answer: text });
    // After the first few questions, two very short answers in a row (e.g. "I don't know")
    // means the questions are now above the learner's level, so stop kindly.
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    if (!q.passage && this.index >= 3) this.struggling = words < 5 ? this.struggling + 1 : 0;
    this.index++;
  }
}
