import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";

export const data = new SlashCommandBuilder()
  .setName("youtube")
  .setDescription("Get the latest YouTube videos");

export const execute = async (interaction: ChatInputCommandInteraction) => {
  await interaction.reply({
    content: "YouTube command executed",
    flags: MessageFlags.Ephemeral,
  });
};

export default {
  data,
  execute,
};
