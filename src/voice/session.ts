import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  EndBehaviorType,
  type AudioPlayer,
  type VoiceConnection,
} from "@discordjs/voice";
import { EmbedBuilder, type Guild, type SendableChannels } from "discord.js";
import {
  chat,
  extractVocab,
  saidTarget,
  scenarioPhrases,
  speak,
  summarize,
  transcribe,
  updateProfile,
  warmUp,
  type Correction,
  type Turn,
  type VocabItem,
} from "../ai/ai.ts";
import { greeting, peopleBlock, practiceBlock, type Mode } from "../ai/prompts.ts";
import type { Scenario } from "../ai/scenarios.ts";
import * as store from "../db/store.ts";
import { opusStreamToPcm, pcmDurationSeconds, VoiceMeter } from "./audio.ts";
import { matchVoiceCommand } from "./commands.ts";
import { QuizRun } from "./quiz.ts";

const MIN_UTTERANCE_SECONDS = 0.6;
const SILENCE_END_MS = 1000;
const MAX_HISTORY_TURNS = 30;
/** How much real voice it takes to interrupt the tutor while it's talking. */
const BARGE_IN_MS = 400;
/** Speaking speed after "slower please". */
const SLOW_SPEED = 0.8;

export const sessions = new Map<string, TutorSession>();

type Participant = { id: string; name: string; profile: string };
export type PersonSummary = { name: string; summary: string };
type Phase = "idle" | "thinking" | "speaking";

export class TutorSession {
  readonly guild: Guild;
  readonly channelId: string;
  readonly connection: VoiceConnection;
  readonly textChannel: SendableChannels | null;
  readonly botUserId: string;
  readonly sessionId: number;
  mode: Mode;

  private player: AudioPlayer;
  private history: Turn[] = [];
  private participants = new Map<string, Participant>();
  private stopping: Promise<PersonSummary[]> | null = null;
  private listening = new Set<string>();

  /** idle = waiting for someone; thinking = transcribing/answering; speaking = playing audio. */
  private phase: Phase = "idle";
  /** Turns run one at a time, in order. */
  private tail: Promise<void> = Promise.resolve();
  /** Last thing the tutor said out loud (for "say that again"). */
  private lastSpoken = "";
  private speedFactor = 1;

  private scenario: Scenario | null = null;
  /** What learners said during the current role-play (for the useful-phrases list). */
  private scenarioLines: string[] = [];
  /** Who spoke during the current role-play (they get its useful phrases in their notebook). */
  private scenarioSpeakers = new Set<string>();
  private quiz: QuizRun | null = null;
  /** Words from /learn that each person is practising: userId → phrases not used yet. */
  private practice = new Map<string, string[]>();

  constructor(opts: {
    guild: Guild;
    channelId: string;
    connection: VoiceConnection;
    textChannel: SendableChannels | null;
    botUserId: string;
    mode: Mode;
  }) {
    this.guild = opts.guild;
    this.channelId = opts.channelId;
    this.connection = opts.connection;
    this.textChannel = opts.textChannel;
    this.botUserId = opts.botUserId;
    this.mode = opts.mode;
    this.sessionId = store.startSession(this.guild.id, this.channelId, this.mode);

    this.player = createAudioPlayer();
    this.player.on("error", (err) => console.error("Audio player error:", err));
    this.connection.subscribe(this.player);

    this.connection.receiver.speaking.on("start", (userId) =>
      this.onSpeakingStart(userId),
    );
  }

  get isStopping() {
    return this.stopping !== null;
  }

  get currentScenario() {
    return this.scenario;
  }

  get quizRunning() {
    return this.quiz !== null;
  }

  /** Greet everyone (or open the role-play if one was chosen at join). */
  start(scenario: Scenario | null = null): Promise<void> {
    warmUp().catch((err) => console.error("LLM warm-up failed:", err));
    if (scenario) return this.setScenario(scenario);
    return this.enqueue(async () => {
      const text = greeting(this.mode);
      this.remember(null, text);
      await this.post(`🤖 **Tutor (${this.mode}):** ${text}`);
      await this.say(text);
    });
  }

  setMode(mode: Mode) {
    this.mode = mode;
  }

  // ---- role-play ------------------------------------------------------------

  /** Start a role-play, or end the current one with `null`. */
  setScenario(next: Scenario | null): Promise<void> {
    return this.enqueue(async () => {
      if (this.scenario) await this.postScenarioPhrases();

      this.scenario = next;
      this.scenarioLines = [];
      this.scenarioSpeakers.clear();
      // A fresh scene: don't let the previous chat leak into the character.
      this.history = [];

      const line = next
        ? next.opening
        : "Great job, that's the end of the role-play! Let's go back to chatting. How did you feel about it?";
      if (next) {
        await this.post(
          `🎭 **Role-play: ${next.emoji} ${next.name}**\nI'm ${next.role}. Your goal: ${next.goal}.\n_Use \`/scenario off\` to finish and get useful phrases._`,
        );
      }
      this.remember(null, line);
      await this.post(`🤖 **Tutor:** ${line}`);
      await this.say(line);
    });
  }

  private async postScenarioPhrases() {
    const sc = this.scenario;
    if (!sc) return;
    try {
      const phrases = await scenarioPhrases(sc, this.scenarioLines);
      if (phrases.length === 0) return;

      // Save the phrases to the notebook of everyone who took part, so /quiz brings them back.
      const savedFor: string[] = [];
      for (const userId of this.scenarioSpeakers) {
        const added = phrases.filter((p) => store.addVocab(userId, p)).length;
        if (added) savedFor.push(this.participants.get(userId)?.name ?? "someone");
      }

      const embed = new EmbedBuilder()
        .setTitle(`💬 Useful phrases: ${sc.emoji} ${sc.name}`)
        .setColor(0x9b59b6)
        .setDescription(
          phrases
            .map(
              (p) =>
                `• **${p.phrase}** — ${p.meaning_en}` +
                (p.meaning_native ? `\n  _${p.meaning_native}_` : "") +
                (p.example ? `\n  “${p.example}”` : ""),
            )
            .join("\n")
            .slice(0, 4000),
        );
      if (savedFor.length) {
        embed.setFooter({ text: `📒 Saved to the notebook of ${savedFor.join(", ")}. Practise them with /quiz.` });
      }
      await this.send({ embeds: [embed] });
    } catch (err) {
      console.error("Failed to make useful phrases:", err);
    }
  }

  // ---- quiz -------------------------------------------------------------------

  /** Start a spoken vocabulary quiz for one person. Returns a message for the command reply. */
  async startQuiz(userId: string, count: number): Promise<{ ok: boolean; message: string }> {
    if (this.quiz) return { ok: false, message: "A quiz is already running." };
    const words = store.pickQuizVocab(userId, count);
    const person = await this.participant(userId);
    if (words.length === 0) {
      return {
        ok: false,
        message: `📒 ${person.name}, your notebook is empty. Keep talking and I'll collect useful words for you!`,
      };
    }
    this.quiz = new QuizRun(userId, person.name, words);
    const quiz = this.quiz;
    this.enqueue(async () => {
      const line = `Quiz time, ${person.name}! ${quiz.question()}`;
      await this.post(`🧩 **Quiz for ${person.name}:** ${quiz.total} question(s). Answer out loud! Say "stop the quiz" to end early.\n**Q1:** ${quiz.question().replace(/^Question \d+ of \d+\. /, "")}`);
      this.lastSpoken = line;
      await this.say(line);
    });
    return { ok: true, message: `🧩 Starting a ${words.length}-question quiz for ${person.name}. Listen!` };
  }

  private async handleQuizAnswer(quiz: QuizRun, person: Participant, text: string) {
    const { correct, feedback, item } = await quiz.answer(text);
    await this.post(
      `${correct ? "✅" : "❌"} **${item.phrase}**: ${feedback}` +
        (quiz.done ? "" : `\n**Q${quiz.results.length + 1}:** ${quiz.question().replace(/^Question \d+ of \d+\. /, "")}`),
    );
    if (!quiz.done) {
      await this.say(`${feedback} ${quiz.question()}`);
      return;
    }
    await this.finishQuiz(quiz, feedback);
  }

  private async finishQuiz(quiz: QuizRun, lead = "") {
    this.quiz = null;
    await this.send({
      embeds: [
        new EmbedBuilder()
          .setTitle(`🧩 Quiz result for ${quiz.userName}: ${quiz.score}/${quiz.results.length}`)
          .setColor(0x1abc9c)
          .setDescription(
            quiz.results.map((r) => `${r.correct ? "✅" : "❌"} ${r.phrase}`).join("\n") ||
              "No questions answered.",
          ),
      ],
    });
    const line = quiz.results.length ? quiz.finalLine() : `Okay, quiz stopped. Let's keep talking!`;
    this.remember(null, line);
    await this.say(lead ? `${lead} ${line}` : line);
  }

  // ---- session end ------------------------------------------------------------

  /**
   * End the session: disconnect, then write a summary and update the memory
   * notes for everyone who spoke. Safe to call more than once.
   */
  stop(): Promise<PersonSummary[]> {
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<PersonSummary[]> {
    this.connection.receiver.speaking.removeAllListeners("start");
    this.player.stop(true);
    this.connection.destroy();
    sessions.delete(this.guild.id);
    store.endSession(this.sessionId);
    this.quiz = null;
    if (this.scenario) await this.postScenarioPhrases();

    const results: PersonSummary[] = [];
    for (const person of this.participants.values()) {
      const corrections = store.getSessionCorrections(this.sessionId, person.id);
      const said = store.getSessionMessages(this.sessionId, person.id);
      if (said.length === 0) continue;
      try {
        results.push({ name: person.name, summary: await summarize(corrections) });
        store.setProfile(person.id, await updateProfile(person.name, person.profile, said, corrections));
      } catch (err) {
        console.error(`Failed to wrap up session for ${person.name}:`, err);
      }
    }
    return results;
  }

  // ---- listening ----------------------------------------------------------------

  private async participant(userId: string): Promise<Participant> {
    const known = this.participants.get(userId);
    if (known) return known;

    let name = "Learner";
    try {
      name = (await this.guild.members.fetch(userId)).displayName;
    } catch {
      // fall back to the generic name
    }
    store.upsertUser(userId, name);
    const person = { id: userId, name, profile: store.getUser(userId)?.profile ?? "" };
    this.participants.set(userId, person);
    return person;
  }

  private onSpeakingStart(userId: string) {
    if (userId === this.botUserId || this.stopping) return;
    if (this.listening.has(userId)) return;
    // While the tutor is transcribing/thinking, ignore new speech (simple turn-taking).
    if (this.phase === "thinking") return;
    // During a quiz, only the person being quizzed is listened to.
    if (this.quiz && userId !== this.quiz.userId) return;

    this.listening.add(userId);
    const startedWhileSpeaking = this.phase === "speaking";
    const meter = new VoiceMeter();
    let interrupted = false;

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: SILENCE_END_MS },
    });

    const onChunk = (chunk: Buffer) => {
      meter.push(chunk);
      if (interrupted || this.phase !== "speaking") return;
      if (meter.voicedMs >= BARGE_IN_MS) {
        // Barge-in: real speech while the tutor talks → stop talking and listen.
        interrupted = true;
        console.log(`Barge-in by ${this.participants.get(userId)?.name ?? userId}`);
        this.player.stop(true);
      }
    };

    opusStreamToPcm(opusStream, onChunk)
      .then((pcm) => {
        if (this.stopping || pcmDurationSeconds(pcm) < MIN_UTTERANCE_SECONDS) return;
        // Started while the tutor was talking and had little real voice
        // (a cough, "mm-hmm", the mic picking up noise) → ignore. If the tutor
        // simply finished first and this was real speech, it goes through.
        if (startedWhileSpeaking && !interrupted && meter.voicedMs < BARGE_IN_MS) return;
        // Not an interruption, and a turn started meanwhile → keep simple turn-taking.
        if (!interrupted && this.phase !== "idle") return;
        return this.enqueue(() => this.handleUtterance(userId, pcm));
      })
      .catch((err) => console.error("Failed to process utterance:", err))
      .finally(() => this.listening.delete(userId));
  }

  /** Run turns one after another (an interruption waits for the cut-off turn to finish). */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.tail.then(async () => {
      if (this.stopping) return;
      this.phase = "thinking";
      try {
        await fn();
      } catch (err) {
        console.error("Tutor turn failed:", err);
        await this.post("⚠️ Sorry, something went wrong on that turn. Please try again.");
      } finally {
        this.phase = "idle";
      }
    });
    this.tail = run.catch(() => {});
    return run;
  }

  private async handleUtterance(userId: string, pcm: Buffer) {
    const text = await transcribe(pcm, this.lastSpoken);
    if (!text) return;
    const person = await this.participant(userId);
    await this.post(`🗣 **${person.name}:** ${text}`);
    store.addMessage(this.sessionId, userId, text);

    // 1) Spoken requests the bot handles itself (no language model needed).
    const command = matchVoiceCommand(text);
    if (command === "stop-quiz" && this.quiz) return this.finishQuiz(this.quiz);
    if (command === "repeat" && this.lastSpoken) {
      await this.post("🔁 _Repeating…_");
      return this.say(this.lastSpoken);
    }
    if (command === "slower" && this.lastSpoken) {
      this.speedFactor = SLOW_SPEED;
      await this.post('🐢 _Speaking slower from now on. Say "normal speed" to change back._');
      return this.say(this.lastSpoken);
    }
    if (command === "normal-speed") {
      this.speedFactor = 1;
      await this.post("🐇 _Back to normal speed._");
      return this.say("Sure, back to normal speed.", false);
    }

    // 2) Quiz answers.
    if (this.quiz && this.quiz.userId === userId) return this.handleQuizAnswer(this.quiz, person, text);

    // 3) Normal conversation (or role-play).
    if (this.scenario) {
      this.scenarioLines.push(text);
      this.scenarioSpeakers.add(userId);
    }
    const usedNewWords = this.checkPracticeWords(userId, text);
    this.history.push({ role: "user", content: `[${person.name}]: ${text}` });
    this.history = this.history.slice(-MAX_HISTORY_TURNS);

    const memory = peopleBlock([...this.participants.values()]) + this.practiceMemory();
    const { reply, corrections } = await chat(this.history, this.mode, memory, this.scenario);
    if (!reply || this.stopping) return;
    this.history.push({ role: "assistant", content: reply });
    store.addMessage(this.sessionId, null, reply);
    store.addCorrections(this.sessionId, userId, corrections);

    const praise = usedNewWords.length
      ? `\n🎯 _${person.name} used a new word: ${usedNewWords.map((w) => `**${w}**`).join(", ")}!_`
      : "";
    await this.post(`🤖 **Tutor:** ${reply}${praise}`, corrections, person.name);
    // Collect notebook words in the background (posted when ready; never delays the conversation).
    void this.collectVocab(person, text);
    await this.say(reply);
  }

  // ---- learning new words (/learn) ------------------------------------------------

  /**
   * Teach new words out loud and keep them in the conversation until the
   * learner has used each one.
   */
  async startLearning(userId: string, topic: string, words: VocabItem[]): Promise<void> {
    const person = await this.participant(userId);
    const current = this.practice.get(userId) ?? [];
    this.practice.set(userId, [...current, ...words.map((w) => w.phrase)]);
    return this.enqueue(async () => {
      const list = words.map((w) => w.phrase);
      const spokenList =
        list.length > 1 ? `${list.slice(0, -1).join(", ")}, and ${list[list.length - 1]}` : list[0];
      const first = words[0];
      const line =
        `${person.name}, here are ${words.length} new words about ${topic}: ${spokenList}. ` +
        `Let's start with "${first.phrase}". It means ${first.meaning_en}. ` +
        (first.example ? `For example: ${first.example} ` : "") +
        `Can you make your own sentence with "${first.phrase}"?`;
      this.remember(null, line);
      await this.say(line);
    });
  }

  /** New words this person just used (and stop practising them). */
  private checkPracticeWords(userId: string, text: string): string[] {
    const words = this.practice.get(userId);
    if (!words?.length) return [];
    const used = words.filter((w) => saidTarget(text, w));
    if (used.length) this.practice.set(userId, words.filter((w) => !used.includes(w)));
    return used;
  }

  private practiceMemory(): string {
    return practiceBlock(
      [...this.practice.entries()].map(([id, words]) => ({
        name: this.participants.get(id)?.name ?? "Learner",
        words,
      })),
    );
  }

  private async collectVocab(person: Participant, text: string) {
    if (this.stopping) return;
    try {
      const saved = (await extractVocab(text)).filter((v) => store.addVocab(person.id, v));
      if (saved.length) await this.post(vocabLines(person.name, saved).trim());
    } catch (err) {
      console.error("Collecting vocabulary failed:", err);
    }
  }

  /** Add a tutor line to the conversation history and the database. */
  private remember(userId: string | null, text: string) {
    this.history.push({ role: "assistant", content: text });
    store.addMessage(this.sessionId, userId, text);
  }

  // ---- speaking & posting ---------------------------------------------------------

  /** Speak text and resolve when playback finishes (or is interrupted). */
  private async say(text: string, rememberForRepeat = true) {
    if (this.stopping) return;
    if (rememberForRepeat) this.lastSpoken = text;
    const { stream, type } = await speak(text, this.mode, this.speedFactor);
    const resource = createAudioResource(stream, { inputType: type });
    this.phase = "speaking";
    this.player.play(resource);
    try {
      await entersState(this.player, AudioPlayerStatus.Playing, 10_000);
      await entersState(this.player, AudioPlayerStatus.Idle, 5 * 60_000);
    } catch (err) {
      console.error("Playback did not complete:", err);
    } finally {
      this.phase = "thinking";
    }
  }

  private async send(message: { content?: string; embeds?: EmbedBuilder[] }) {
    if (!this.textChannel) return;
    try {
      await this.textChannel.send(message);
    } catch (err) {
      console.error("Failed to post message:", err);
    }
  }

  async post(content: string, corrections: Correction[] = [], forName = "") {
    const embeds =
      corrections.length > 0
        ? [
            new EmbedBuilder()
              .setTitle(forName ? `✏️ Corrections for ${forName}` : "✏️ Corrections")
              .setColor(0xf5a623)
              .setDescription(
                corrections
                  .map((c) => `~~${c.said}~~ → **${c.better}**\n_${c.why}_`)
                  .join("\n\n")
                  .slice(0, 4000),
              ),
          ]
        : [];
    await this.send({ content: content.slice(0, 2000), embeds });
  }
}

/** "📒 Saved to Tunn's notebook: nervous — worried or a bit scared (lo lắng)" */
function vocabLines(name: string, saved: VocabItem[]): string {
  if (saved.length === 0) return "";
  return (
    `\n📒 _Saved to ${name}'s notebook:_ ` +
    saved
      .map((v) => `**${v.phrase}** — ${v.meaning_en}${v.meaning_native ? ` (${v.meaning_native})` : ""}`)
      .join(" · ")
  );
}

/** Format per-person summaries as Discord embeds (max 10 per message). */
export function summaryEmbeds(results: PersonSummary[]): EmbedBuilder[] {
  return results.slice(0, 10).map((r) =>
    new EmbedBuilder()
      .setTitle(`📝 ${r.name}`)
      .setColor(0x4a90d9)
      .setDescription(r.summary.slice(0, 4000) || "No summary."),
  );
}

