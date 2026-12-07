import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { forgetUser } from "../db/store.ts";

export const data = new SlashCommandBuilder()
  .setName("forget-me")
  .setDescription("Delete everything the tutor has saved about you");

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const existed = forgetUser(interaction.user.id);
  await interaction.reply({
    content: existed
      ? "🗑 Done. All your saved conversations, corrections and notes were deleted."
      : "Nothing was saved about you.",
    flags: MessageFlags.Ephemeral,
  });
};

export default { data, execute };
