import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { getVoiceConnection } from "@discordjs/voice";
import { sessions, summaryEmbeds } from "../voice/session.ts";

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

  await interaction.deferReply();
  const results = await session.stop();
  await interaction.editReply({
    content:
      results.length > 0
        ? "👋 Session ended. Here's how everyone did:"
        : "👋 Session ended. Nobody spoke this time!",
    embeds: summaryEmbeds(results),
  });
};

export default { data, execute };
