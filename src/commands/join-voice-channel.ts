import {
  ChannelType,
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionsBitField,
  SlashCommandBuilder,
} from "discord.js";
import {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import { MODES, type Mode } from "../ai/prompts.ts";
import { findScenario, SCENARIOS } from "../ai/scenarios.ts";
import { sessions, TutorSession } from "../voice/session.ts";
import { latestAssessment, nextStep } from "../db/store.ts";
import { stepLine } from "../voice/roadmap.ts";

export const data = new SlashCommandBuilder()
  .setName("join-channel")
  .setDescription("Join a voice channel")
  .addChannelOption((option) =>
    option
      .setName("channel")
      .setDescription("Voice channel to join (optional)")
      .setRequired(false),
  )
  .addStringOption((option) =>
    option
      .setName("mode")
      .setDescription("Friend (casual chat) or teacher (corrects everything)")
      .setRequired(false)
      .addChoices(...MODES.map((m) => ({ name: m, value: m }))),
  )
  .addStringOption((option) =>
    option
      .setName("scenario")
      .setDescription("Start straight away with a role-play situation")
      .setRequired(false)
      .addChoices(...SCENARIOS.map((s) => ({ name: `${s.emoji} ${s.name}`, value: s.id }))),
  )
  .addBooleanOption((option) =>
    option
      .setName("private")
      .setDescription("Don't post the conversation in this chat; send it to each person's DMs instead")
      .setRequired(false),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({
      content: interaction.guildId
        ? // The command was run in a server, but the bot isn't a member there (the app was
          // added to someone's account with "Add to My Apps", not to the server).
          "I'm not a member of this server yet, so I can't join its voice channels. " +
          "Ask a server admin to add me with **Add to Server** (the bot invite link), then try again."
        : "This command only works in a server. Voice chat isn't available in DMs.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const optionChannel = interaction.options.getChannel("channel");
  const member = interaction.member as any;
  const memberVoiceChannel = member?.voice?.channel ?? null;
  let channel: any = optionChannel ?? memberVoiceChannel;

  if (!channel) {
    const voiceChannels = guild.channels.cache.filter(
      (c) => c.type === ChannelType.GuildVoice,
    );

    const byName = voiceChannels.find(
      (c) => c.name.toLowerCase() === "general",
    );

    const me = guild.members.me;
    const canJoin = (c: any) => {
      if (!me) return true;
      const perms = c.permissionsFor(me);
      return (
        perms?.has(PermissionsBitField.Flags.ViewChannel) &&
        perms?.has(PermissionsBitField.Flags.Connect)
      );
    };

    channel =
      (byName && canJoin(byName) ? byName : null) ??
      voiceChannels.find((c) => canJoin(c)) ??
      null;

    if (!channel) {
      await interaction.reply(
        "No joinable voice channel found (try passing the `channel` option).",
      );
      return;
    }
  }

  if (!("id" in channel) || !("guild" in channel)) {
    await interaction.reply("That channel type is not supported.");
    return;
  }

  const mode = (interaction.options.getString("mode") ?? "friend") as Mode;
  const isPrivate = interaction.options.getBoolean("private") ?? false;
  // In private mode, command replies are only visible to the person who ran them.
  const flags = isPrivate ? MessageFlags.Ephemeral : undefined;

  const existing = getVoiceConnection(guild.id);
  if (existing) {
    const currentChannelId = (existing.joinConfig as any)?.channelId ?? null;
    if (currentChannelId === (channel as any).id && sessions.has(guild.id)) {
      await interaction.reply(
        `Already in voice channel: ${(channel as any).name}. Use /mode to switch persona or /leave to stop.`,
      );
      return;
    }

    const oldSession = sessions.get(guild.id);
    if (oldSession) {
      // Ends the old session (disconnects, saves memory in the background).
      oldSession.stop().catch((err) => console.error("Ending old session failed:", err));
    } else {
      existing.destroy();
    }
  }

  const connection = joinVoiceChannel({
    channelId: (channel as any).id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
  });

  await interaction.deferReply({ flags });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  } catch {
    connection.destroy();
    await interaction.editReply("Could not connect to the voice channel.");
    return;
  }

  const textChannel =
    interaction.channel && interaction.channel.isSendable()
      ? interaction.channel
      : null;

  const session = new TutorSession({
    guild,
    channelId: (channel as any).id,
    connection,
    textChannel,
    botUserId: interaction.client.user.id,
    ownerId: interaction.user.id,
    isPrivate,
    mode,
  });
  sessions.set(guild.id, session);

  await interaction.editReply(
    `Joined **${(channel as any).name}** in **${mode}** mode${isPrivate ? " 🔒 **(private)**" : ""}. Start talking! (/mode to switch, /leave to finish)\n` +
      (isPrivate
        ? "🔒 Nothing will be posted in this chat. Each person gets their transcript, corrections and results in their **DMs**.\n"
        : "") +
      "🗒 Conversations are saved to help track your progress. Use /progress to see it, or /forget-me to delete your data.",
  );
  // Point the learner to their next roadmap step, or to the level test.
  const userId = interaction.user.id;
  const next = nextStep(userId);
  const hint = next
    ? `🗺️ **Your next step:** ${stepLine(next)}`
    : latestAssessment(userId)
      ? "🗺️ Roadmap complete! Try `/level-test` again to see your progress."
      : "🎓 New here? Try `/level-test` to find your level and get a personal 4-week roadmap.";
  await interaction.followUp({ content: hint, flags });

  const scenario = findScenario(interaction.options.getString("scenario"));
  session.start(scenario).catch((err) => console.error("Greeting failed:", err));
};

export default {
  data,
  execute,
};
