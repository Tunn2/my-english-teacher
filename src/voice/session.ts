import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  EndBehaviorType,
  type AudioPlayer,
  type VoiceConnection,
} from "@discordjs/voice";
import { EmbedBuilder, MessageFlags, type Guild, type SendableChannels } from "discord.js";
import {
  assessLevel,
  buildRoadmap,
  chat,
  makeDrills,
  shadowSentences,
  extractVocab,
  saidTarget,
  scenarioPhrases,
  speak,
  summarize,
  transcribe,
  transcribeWords,
  updateProfile,
  warmUp,
  type Correction,
  type Turn,
  type VocabItem,
} from "../ai/ai.ts";
import { focusBlock, greeting, peopleBlock, practiceBlock, type Mode } from "../ai/prompts.ts";
import type { Scenario } from "../ai/scenarios.ts";
import * as store from "../db/store.ts";
import { opusStreamToPcm, pcmDurationSeconds, VoiceMeter } from "./audio.ts";
import { matchVoiceCommand } from "./commands.ts";
import { QuizRun } from "./quiz.ts";
import type { Exercise } from "./exercise.ts";
import { DrillRun } from "./drill.ts";
import { ShadowRun } from "./shadow.ts";
import type { HeardWord } from "../ai/local-audio.ts";
import { PlacementTest } from "./placement.ts";
import { assessmentEmbed, roadmapEmbed, stepAction, stepLine } from "./roadmap.ts";

const MIN_UTTERANCE_SECONDS = 0.6;
const SILENCE_END_MS = 1000;
/** Longer pause allowed during the level test, so thinking pauses don't cut answers off. */
const TEST_SILENCE_END_MS = 2000;
/** Voice speed for the sentences in /shadow. */
const SHADOW_SPEED = 0.85;
/** Sentences someone must say in a session to complete a "talk" roadmap step. */
const TALK_STEP_SENTENCES = 6;
const MAX_HISTORY_TURNS = 30;
/** How much real voice it takes to interrupt the tutor while it's talking. */
const BARGE_IN_MS = 400;
/** How long playback may wait for the next sentence before giving up. */
const MAX_SPEECH_GAP_MS = 10_000;
/** Speaking speed after "slower please". */
const SLOW_SPEED = 0.8;

export const sessions = new Map<string, TutorSession>();

/** Reply flags for commands: "only you can see this" while a private session runs in the server. */
export const replyFlags = (guildId: string | null) =>
  guildId && sessions.get(guildId)?.isPrivate ? MessageFlags.Ephemeral : undefined;

type Participant = { id: string; name: string; profile: string; level: string };
export type PersonSummary = { userId: string; name: string; summary: string };
type Phase = "idle" | "thinking" | "speaking";

export class TutorSession {
  readonly guild: Guild;
  readonly channelId: string;
  readonly connection: VoiceConnection;
  readonly textChannel: SendableChannels | null;
  readonly botUserId: string;
  /** Who ran /join-channel. */
  readonly ownerId: string;
  /** Private mode: nothing in the server chat; everything goes to DMs. */
  readonly isPrivate: boolean;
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
  /** A running quiz, mistake drill or shadowing exercise (one person at a time). */
  private exercise: Exercise | null = null;
  /** Words from /learn that each person is practising: userId → phrases not used yet. */
  private practice = new Map<string, string[]>();
  private placement: PlacementTest | null = null;

  constructor(opts: {
    guild: Guild;
    channelId: string;
    connection: VoiceConnection;
    textChannel: SendableChannels | null;
    botUserId: string;
    ownerId: string;
    isPrivate: boolean;
    mode: Mode;
  }) {
    this.guild = opts.guild;
    this.channelId = opts.channelId;
    this.connection = opts.connection;
    this.textChannel = opts.textChannel;
    this.botUserId = opts.botUserId;
    this.ownerId = opts.ownerId;
    this.isPrivate = opts.isPrivate;
    this.mode = opts.mode;
    this.sessionId = store.startSession(this.guild.id, this.channelId, this.mode);

    // While the next sentence is still being generated, the player sends silence.
    // The default gives up after 5 empty frames (100 ms) and cuts off the rest of
    // the reply; a long sentence can take a few seconds, so wait up to 10 s.
    this.player = createAudioPlayer({ behaviors: { maxMissedFrames: Math.round(MAX_SPEECH_GAP_MS / 20) } });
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

  get exerciseRunning() {
    return this.exercise !== null;
  }

  /** Greet everyone (or open the role-play if one was chosen at join). */
  start(scenario: Scenario | null = null): Promise<void> {
    warmUp().catch((err) => console.error("LLM warm-up failed:", err));
    if (scenario) return this.setScenario(scenario);
    return this.enqueue(async () => {
      const text = greeting(this.mode);
      this.remember(null, text);
      if (this.isPrivate) {
        await this.send({
          content: `🔒 **Private session in ${this.guild.name}.** Nothing is posted in the server. Your transcript, corrections and results will appear here.`,
        });
      }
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
    for (const userId of this.scenarioSpeakers) {
      if (store.getSessionMessages(this.sessionId, userId).length) await this.tickStep(userId, "scenario", sc.id);
    }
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
    const busy = this.exerciseBlocker();
    if (busy) return { ok: false, message: busy };
    const words = store.pickQuizVocab(userId, count);
    const person = await this.participant(userId);
    if (words.length === 0) {
      return {
        ok: false,
        message: `📒 ${person.name}, your notebook is empty. Keep talking and I'll collect useful words for you!`,
      };
    }
    this.startExercise(new QuizRun(userId, person.name, words), `Quiz time, ${person.name}!`);
    return { ok: true, message: `🧩 Starting a ${words.length}-question quiz for ${person.name}. Listen!` };
  }

  /** Practise someone's own past mistakes (/mistakes). */
  async startDrill(userId: string, count: number): Promise<{ ok: boolean; message: string }> {
    const busy = this.exerciseBlocker();
    if (busy) return { ok: false, message: busy };
    const person = await this.participant(userId);
    const mistakes = store.drillCandidates(userId);
    if (mistakes.length < 3) {
      return {
        ok: false,
        message: `🔁 ${person.name}, I haven't saved enough of your mistakes yet (${mistakes.length}). Keep talking with me and try again later!`,
      };
    }
    const drills = await makeDrills(mistakes, count);
    if (drills.length === 0) return { ok: false, message: "Sorry, I couldn't make the drill this time. Please try again." };
    if (this.exerciseBlocker()) return { ok: false, message: this.exerciseBlocker()! };
    this.startExercise(new DrillRun(userId, person.name, drills), `Let's practise your mistakes, ${person.name}!`);
    return { ok: true, message: `🔁 Starting a ${drills.length}-exercise mistake drill for ${person.name}. Listen!` };
  }

  /** Pronunciation practice: repeat after me (/shadow). */
  async startShadow(userId: string, topic: string): Promise<{ ok: boolean; message: string }> {
    const busy = this.exerciseBlocker();
    if (busy) return { ok: false, message: busy };
    const person = await this.participant(userId);
    const level = store.latestAssessment(userId)?.level ?? "";
    const problems = store.topProblemWords(userId, 8).map((w) => w.word);
    const sentences = await shadowSentences(level, topic, problems);
    if (sentences.length === 0) return { ok: false, message: "Sorry, I couldn't prepare sentences this time. Please try again." };
    if (this.exerciseBlocker()) return { ok: false, message: this.exerciseBlocker()! };
    this.startExercise(
      new ShadowRun(userId, person.name, sentences),
      `Let's practise pronunciation, ${person.name}. Listen, then repeat as clearly as you can.`,
    );
    return { ok: true, message: `🎙 Starting shadowing for ${person.name}${topic ? ` (${topic})` : ""}. Listen and repeat!` };
  }

  /** Why a new exercise can't start right now (or null if it can). */
  exerciseBlocker(): string | null {
    if (this.exercise) return `${this.exercise.title} is already running for ${this.exercise.userName}. Try again after it.`;
    if (this.placement) return "A level test is running. Try again after it.";
    return null;
  }

  /** Begin an exercise: post the rules and ask the first question. */
  startExercise(ex: Exercise, opening: string) {
    this.exercise = ex;
    this.enqueue(async () => {
      await this.post(`${ex.intro()}\n**Q1:** ${ex.questionText()}`, [], "", ex.userId);
      const line = `${opening} ${ex.question()}`;
      this.lastSpoken = line;
      await this.say(line);
    });
  }

  private async handleExerciseAnswer(ex: Exercise, text: string, words?: HeardWord[]) {
    const reply = await ex.answer(text, words);
    if (this.exercise !== ex) return; // stopped meanwhile
    const post = reply.post ?? `${reply.correct ? "✅" : "❌"} ${reply.feedback}`;
    const next = ex.done || reply.retry ? "" : `\n**Q${ex.results.length + 1}:** ${ex.questionText()}`;
    await this.post(post + next, [], "", ex.userId);
    if (reply.retry) {
      this.lastSpoken = reply.feedback;
      await this.say(reply.feedback);
      return;
    }
    if (!ex.done) {
      const line = `${reply.feedback} ${ex.question()}`;
      this.lastSpoken = line;
      await this.say(line);
      return;
    }
    await this.finishExercise(ex, reply.feedback);
  }

  private async finishExercise(ex: Exercise, lead = "") {
    this.exercise = null;
    await this.send({
      embeds: [
        new EmbedBuilder()
          .setTitle(`${ex.title} result for ${ex.userName}: ${ex.score}/${ex.results.length}`)
          .setColor(0x1abc9c)
          .setDescription(
            ex.results.map((r) => `${r.correct ? "✅" : "❌"} ${r.label}${r.note ? ` (${r.note})` : ""}`).join("\n").slice(0, 4000) ||
              "No questions answered.",
          ),
      ],
    }, ex.userId);
    if (ex.kind === "quiz" && ex.results.length >= 3) await this.tickStep(ex.userId, "quiz");
    const line = ex.results.length ? ex.finalLine() : `Okay, stopped. Let's keep talking!`;
    this.remember(null, line);
    await this.say(lead ? `${lead} ${line}` : line);
  }

  // ---- level test & roadmap -------------------------------------------------------

  /** Start the spoken placement test for one person. */
  async startPlacement(userId: string): Promise<{ ok: boolean; message: string }> {
    if (this.placement) return { ok: false, message: "A level test is already running." };
    if (this.exercise) return { ok: false, message: `${this.exercise.title} is running. Try again after it.` };
    const person = await this.participant(userId);
    const test = new PlacementTest(userId, person.name);
    this.placement = test;
    this.enqueue(async () => {
      await this.post(
        `🎓 **Level test for ${person.name}:** ${test.total} questions, about 8–10 minutes. ` +
          `Answer out loud, as much as you can; take your time. Say "say that again" to hear a question again, or "stop the test" to end early.\n` +
          `**Q1:** ${test.questionText()}`,
        [],
        "",
        userId,
      );
      const intro =
        `Okay ${person.name}, let's find your English level. I'll ask you ${test.total} questions, and they get a bit harder each time. ` +
        `Don't worry about mistakes, just say as much as you can. ${test.question()}`;
      this.lastSpoken = intro;
      await this.say(intro);
    });
    return { ok: true, message: `🎓 Starting the level test for ${person.name}. Listen!` };
  }

  private async handlePlacementAnswer(test: PlacementTest, text: string) {
    test.answer(text);
    if (!test.done) {
      await this.post(`**Q${test.number}:** ${test.questionText()}`, [], "", test.userId);
      const ack = ["Thank you.", "Okay, thanks.", "Great.", "Thanks for that.", "Alright."][test.number % 5];
      await this.say(`${ack} ${test.question()}`);
      return;
    }
    await this.finishPlacement(test, false);
  }

  /** Assess the answers, then build the roadmap in the background. */
  private async finishPlacement(test: PlacementTest, stoppedByLearner: boolean) {
    this.placement = null;
    if (test.answers.length < 3) {
      await this.post("🎓 _Level test cancelled (too few answers to judge). Try `/level-test` again any time._", [], "", test.userId);
      return this.say("Okay, let's stop the test here. We can try again any time!", false);
    }

    await this.post("⏳ _Checking your answers… this takes about 20 seconds._", [], "", test.userId);
    const previous = store.latestAssessment(test.userId)?.level;
    // Talk while the model works.
    const [assessment] = await Promise.all([
      assessLevel(test.answers, test.endedEarly && !stoppedByLearner),
      this.say(
        test.endedEarly
          ? `Thank you, ${test.userName}, that's enough for today. You did well! Give me a moment to check your answers.`
          : `That's the end of the test. Thank you, ${test.userName}! Give me a moment to check your answers.`,
        false,
      ),
    ]);
    store.saveAssessment(test.userId, assessment);
    const person = this.participants.get(test.userId);
    if (person) person.level = assessment.level;

    await this.send({ embeds: [assessmentEmbed(test.userName, assessment, previous)] }, test.userId);
    const levelLine =
      `Your English level is about ${assessment.level.replace("+", " plus")}. ` +
      (assessment.strengths[0] ? `A strength: ${assessment.strengths[0]}. ` : "") +
      (assessment.weaknesses[0] ? `Something to work on: ${assessment.weaknesses[0]}. ` : "") +
      `I'm now making a four-week plan for you.`;
    this.remember(null, levelLine);
    await this.say(levelLine);

    // The roadmap takes ~20 s more: build it without blocking the conversation.
    void this.makeRoadmap(test.userId, test.userName, assessment.level);
  }

  private async makeRoadmap(userId: string, name: string, level: string) {
    try {
      const assessment = store.latestAssessment(userId);
      if (!assessment) return;
      const weeks = await buildRoadmap(assessment);
      if (weeks.length === 0) throw new Error("empty roadmap");
      store.saveRoadmap(userId, weeks);
      const steps = store.getRoadmap(userId);
      await this.send({ embeds: [roadmapEmbed(name, level, steps)] }, userId);
      const first = steps[0];
      if (!this.stopping && first) {
        this.enqueue(async () => {
          const line = `${name}, your four-week plan is ready! Type slash roadmap any time to see it. Your first step: ${first.description}`;
          this.remember(null, line);
          await this.say(line);
        });
      }
    } catch (err) {
      console.error("Building the roadmap failed:", err);
      await this.post("⚠️ _I couldn't build the roadmap this time. Use `/roadmap` to try again._", [], "", userId);
    }
  }

  /** Tick off a roadmap step and tell the learner. */
  private async tickStep(userId: string, kind: store.StepKind, target?: string) {
    const step = store.completeStep(userId, kind, target);
    if (!step) return;
    const name = this.participants.get(userId)?.name ?? "someone";
    const next = store.nextStep(userId);
    await this.post(
      `✅ _Roadmap step done for ${name}:_ ${step.description}` + (next ? `\n👉 _Next:_ ${stepLine(next)}` : "\n🎉 _Roadmap complete!_"),
      [],
      "",
      userId,
    );
  }

  private focusMemory(): string {
    return focusBlock(
      [...this.participants.values()].map((p) => {
        const step = store.nextStep(p.id);
        return {
          name: p.name,
          level: p.level,
          focus: step?.kind === "talk" ? `${step.description}${step.target ? ` (topic: ${step.target})` : ""}` : "",
        };
      }),
    );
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
    this.exercise = null;
    this.placement = null;
    if (this.scenario) await this.postScenarioPhrases();

    const results: PersonSummary[] = [];
    for (const person of this.participants.values()) {
      const corrections = store.getSessionCorrections(this.sessionId, person.id);
      const said = store.getSessionMessages(this.sessionId, person.id);
      if (said.length === 0) continue;
      try {
        let summary = await summarize(corrections);
        // A "talk" step counts as done once they've had a real conversation.
        if (said.length >= TALK_STEP_SENTENCES && store.nextStep(person.id)?.kind === "talk") {
          const step = store.completeStep(person.id, "talk");
          if (step) summary += `\n\n✅ Roadmap step done: ${step.description}`;
        }
        const next = store.nextStep(person.id);
        if (next) summary += `\n👉 Next step: ${stepAction(next)}`;
        results.push({ userId: person.id, name: person.name, summary });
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
    const person = {
      id: userId,
      name,
      profile: store.getUser(userId)?.profile ?? "",
      level: store.latestAssessment(userId)?.level ?? "",
    };
    this.participants.set(userId, person);
    return person;
  }

  private onSpeakingStart(userId: string) {
    if (userId === this.botUserId || this.stopping) return;
    if (this.listening.has(userId)) return;
    // While the tutor is transcribing/thinking, ignore new speech (simple turn-taking).
    if (this.phase === "thinking") return;
    // During an exercise, only the person doing it is listened to.
    if (this.exercise && userId !== this.exercise.userId) return;
    if (this.placement && userId !== this.placement.userId) return;

    this.listening.add(userId);
    const startedWhileSpeaking = this.phase === "speaking";
    const meter = new VoiceMeter();
    let interrupted = false;

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: this.placement ? TEST_SILENCE_END_MS : SILENCE_END_MS,
      },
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
    // Shadowing scores pronunciation: no context hint (it would make Whisper "hear"
    // the target sentence), and keep per-word confidence.
    const shadowing = this.exercise?.kind === "shadow" && this.exercise.userId === userId;
    const { text, words } = shadowing
      ? await transcribeWords(pcm)
      : { text: await transcribe(pcm, this.lastSpoken), words: undefined };
    if (!text) return;
    const person = await this.participant(userId);
    await this.post(`🗣 **${person.name}:** ${text}`, [], "", userId);
    store.addMessage(this.sessionId, userId, text);

    // 1) Spoken requests the bot handles itself (no language model needed).
    const command = matchVoiceCommand(text);
    if (command === "stop-quiz" && this.exercise?.userId === userId) return this.finishExercise(this.exercise);
    if (command === "stop-quiz" && this.placement && this.placement.userId === userId) {
      return this.finishPlacement(this.placement, true);
    }
    if (command === "repeat" && this.lastSpoken) {
      await this.post("🔁 _Repeating…_", [], "", userId);
      return this.say(this.lastSpoken);
    }
    if (command === "slower" && this.lastSpoken) {
      this.speedFactor = SLOW_SPEED;
      await this.post('🐢 _Speaking slower from now on. Say "normal speed" to change back._', [], "", userId);
      return this.say(this.lastSpoken);
    }
    if (command === "normal-speed") {
      this.speedFactor = 1;
      await this.post("🐇 _Back to normal speed._", [], "", userId);
      return this.say("Sure, back to normal speed.", false);
    }

    // 2) Level-test and quiz answers.
    if (this.placement && this.placement.userId === userId) return this.handlePlacementAnswer(this.placement, text);
    if (this.exercise && this.exercise.userId === userId) return this.handleExerciseAnswer(this.exercise, text, words);

    // 3) Normal conversation (or role-play).
    if (this.scenario) {
      this.scenarioLines.push(text);
      this.scenarioSpeakers.add(userId);
    }
    const usedNewWords = this.checkPracticeWords(userId, text);
    this.history.push({ role: "user", content: `[${person.name}]: ${text}` });
    this.history = this.history.slice(-MAX_HISTORY_TURNS);

    const memory = peopleBlock([...this.participants.values()]) + this.practiceMemory() + this.focusMemory();
    const { reply, corrections } = await chat(this.history, this.mode, memory, this.scenario);
    if (!reply || this.stopping) return;
    this.history.push({ role: "assistant", content: reply });
    store.addMessage(this.sessionId, null, reply);
    store.addCorrections(this.sessionId, userId, corrections);

    const praise = usedNewWords.length
      ? `\n🎯 _${person.name} used a new word: ${usedNewWords.map((w) => `**${w}**`).join(", ")}!_`
      : "";
    await this.post(`🤖 **Tutor:** ${reply}${praise}`, corrections, person.name, userId);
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
      if (saved.length) await this.post(vocabLines(person.name, saved).trim(), [], "", person.id);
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
    // Shadowing: model sentences a little slower so they're easy to copy.
    const speed = this.exercise?.kind === "shadow" ? Math.min(this.speedFactor, SHADOW_SPEED) : this.speedFactor;
    const { stream, type } = await speak(text, this.mode, speed);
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

  /** People who couldn't receive DMs (told once in the channel). */
  private dmBlocked = new Set<string>();

  /**
   * Deliver a message. Normal mode: the session's text channel.
   * Private mode: a DM to `to`, or to everyone in the session when `to` is not given.
   */
  async send(message: { content?: string; embeds?: EmbedBuilder[] }, to?: string) {
    if (!this.isPrivate) {
      if (!this.textChannel) return;
      try {
        await this.textChannel.send(message);
      } catch (err) {
        console.error("Failed to post message:", err);
      }
      return;
    }
    const recipients = to ? [to] : this.audience();
    await Promise.all(recipients.map((id) => this.sendDm(id, message)));
  }

  /** Everyone who should see general messages in private mode. */
  private audience(): string[] {
    return [...new Set([this.ownerId, ...this.participants.keys()])];
  }

  private async sendDm(userId: string, message: { content?: string; embeds?: EmbedBuilder[] }) {
    if (this.dmBlocked.has(userId)) return;
    try {
      await this.guild.client.users.send(userId, message);
    } catch (err) {
      this.dmBlocked.add(userId);
      console.error(`Can't DM ${userId}:`, (err as Error).message);
      // Tell them once, without revealing anything from the conversation.
      await this.textChannel
        ?.send(
          `🔒 <@${userId}> I can't send you private messages, so your corrections from this private session won't be shown. ` +
            "To fix it: right-click the server icon → **Privacy Settings** → turn on **Direct Messages**.",
        )
        .catch(() => {});
    }
  }

  async post(content: string, corrections: Correction[] = [], forName = "", to?: string) {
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
    await this.send({ content: content.slice(0, 2000), embeds }, to);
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

/**
 * Show the end-of-session summaries: in the channel normally, or each person's
 * own summary in their DMs for a private session.
 */
export async function deliverSummaries(session: TutorSession, results: PersonSummary[], intro: string) {
  if (!session.isPrivate) {
    if (results.length) await session.send({ content: intro, embeds: summaryEmbeds(results) });
    return;
  }
  for (const r of results) {
    await session.send({ content: `👋 Session ended. Here's how you did:`, embeds: summaryEmbeds([r]) }, r.userId);
  }
}
