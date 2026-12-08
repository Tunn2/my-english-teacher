import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("level-test")
  .setDescription("A spoken test (about 10 min) to find your English level and build your roadmap");

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const session = interaction.guildId ? sessions.get(interaction.guildId) : null;
  if (!session) {
    await interaction.reply({
      content: "The level test is spoken. Join a voice channel and use /join-channel first.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });
  const { message } = await session.startPlacement(interaction.user.id);
  await interaction.editReply(message);
};

export default { data, execute };
