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
  speak,
  summarize,
  transcribe,
  updateProfile,
  warmUp,
  type Correction,
  type Turn,
} from "../ai/ai.ts";
import { greeting, peopleBlock, type Mode } from "../ai/prompts.ts";
import * as store from "../db/store.ts";
import { opusStreamToPcm, pcmDurationSeconds } from "./audio.ts";

const MIN_UTTERANCE_SECONDS = 0.6;
const SILENCE_END_MS = 1000;
const MAX_HISTORY_TURNS = 30;

export const sessions = new Map<string, TutorSession>();

type Participant = { id: string; name: string; profile: string };
export type PersonSummary = { name: string; summary: string };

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
  private busy = false;
  private stopping: Promise<PersonSummary[]> | null = null;
  private listening = new Set<string>();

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

  async start() {
    warmUp().catch((err) => console.error("LLM warm-up failed:", err));
    const text = greeting(this.mode);
    this.history.push({ role: "assistant", content: text });
    store.addMessage(this.sessionId, null, text);
    await this.post(`🤖 **Tutor (${this.mode}):** ${text}`);
    await this.say(text);
  }

  setMode(mode: Mode) {
    this.mode = mode;
  }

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

    const results: PersonSummary[] = [];
    for (const person of this.participants.values()) {
      const corrections = store.getSessionCorrections(this.sessionId, person.id);
      const said = store.getSessionMessages(this.sessionId, person.id);
      try {
        results.push({ name: person.name, summary: await summarize(corrections) });
        store.setProfile(person.id, await updateProfile(person.name, person.profile, said, corrections));
      } catch (err) {
        console.error(`Failed to wrap up session for ${person.name}:`, err);
      }
    }
    return results;
  }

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
    // Ignore speech while we're already listening to this user, or while
    // the tutor is thinking/speaking (simple turn-taking).
    if (this.listening.has(userId) || this.busy) return;

    this.listening.add(userId);
    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: SILENCE_END_MS },
    });

    opusStreamToPcm(opusStream)
      .then((pcm) => this.handleUtterance(userId, pcm))
      .catch((err) => console.error("Failed to process utterance:", err))
      .finally(() => this.listening.delete(userId));
  }

  private async handleUtterance(userId: string, pcm: Buffer) {
    if (this.busy || this.stopping) return;
    if (pcmDurationSeconds(pcm) < MIN_UTTERANCE_SECONDS) return;

    this.busy = true;
    try {
      const lastTutorLine = [...this.history].reverse().find((t) => t.role === "assistant");
      const text = await transcribe(pcm, lastTutorLine?.content ?? "");
      if (!text) return;
      const person = await this.participant(userId);
      await this.post(`🗣 **${person.name}:** ${text}`);
      store.addMessage(this.sessionId, userId, text);

      this.history.push({ role: "user", content: `[${person.name}]: ${text}` });
      this.history = this.history.slice(-MAX_HISTORY_TURNS);

      const memory = peopleBlock([...this.participants.values()]);
      const { reply, corrections } = await chat(this.history, this.mode, memory);
      if (!reply || this.stopping) return;
      this.history.push({ role: "assistant", content: reply });
      store.addMessage(this.sessionId, null, reply);
      store.addCorrections(this.sessionId, userId, corrections);

      await this.post(`🤖 **Tutor:** ${reply}`, corrections, person.name);
      await this.say(reply);
    } catch (err) {
      console.error("Tutor turn failed:", err);
      await this.post("⚠️ Sorry, something went wrong on that turn. Please try again.");
    } finally {
      this.busy = false;
    }
  }

  /** Speak text and resolve when playback finishes. */
  private async say(text: string) {
    const { stream, type } = await speak(text, this.mode);
    const resource = createAudioResource(stream, { inputType: type });
    this.player.play(resource);
    try {
      await entersState(this.player, AudioPlayerStatus.Playing, 10_000);
      await entersState(this.player, AudioPlayerStatus.Idle, 5 * 60_000);
    } catch (err) {
      console.error("Playback did not complete:", err);
    }
  }

  async post(content: string, corrections: Correction[] = [], forName = "") {
    if (!this.textChannel) return;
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
    try {
      await this.textChannel.send({ content: content.slice(0, 2000), embeds });
    } catch (err) {
      console.error("Failed to post message:", err);
    }
  }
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
