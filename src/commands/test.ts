import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";

export const data = new SlashCommandBuilder()
  .setName("test")
  .setDescription("Test command");

export const execute = async (interaction: ChatInputCommandInteraction) => {
  await interaction.reply({
    content: "Test command executed",
    flags: MessageFlags.Ephemeral,
  });
};

export default {
  data,
  execute,
};
