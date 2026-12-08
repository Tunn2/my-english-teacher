import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { getVoiceConnection } from "@discordjs/voice";
import { deliverSummaries, replyFlags, sessions, summaryEmbeds } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("leave")
  .setDescription("End the practice session and get a summary for each person");

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const guildId = interaction.guildId;
  const session = guildId ? sessions.get(guildId) : null;
  if (!session) {
    if (guildId) getVoiceConnection(guildId)?.destroy();
    await interaction.reply({
      content: "No active session.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: replyFlags(guildId) });
  const results = await session.stop();

  if (session.isPrivate) {
    // Each person gets only their own summary, by DM.
    await deliverSummaries(session, results, "");
    await interaction.editReply("👋 Session ended. Everyone's summary was sent to their DMs.");
    return;
  }
  await interaction.editReply({
    content:
      results.length > 0
        ? "👋 Session ended. Here's how everyone did:"
        : "👋 Session ended. Nobody spoke this time!",
    embeds: summaryEmbeds(results),
  });
};

export default { data, execute };
