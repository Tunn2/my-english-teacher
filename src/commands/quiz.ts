import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("quiz")
  .setDescription("Spoken quiz on the words in your vocabulary notebook")
  .addIntegerOption((option) =>
    option
      .setName("questions")
      .setDescription("How many questions (default 5)")
      .setMinValue(1)
      .setMaxValue(15)
      .setRequired(false),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const session = interaction.guildId ? sessions.get(interaction.guildId) : null;
  if (!session) {
    await interaction.reply({
      content: "No active session. Join a voice channel and use /join-channel first.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const count = interaction.options.getInteger("questions") ?? 5;
  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });
  const { message } = await session.startQuiz(interaction.user.id, count);
  await interaction.editReply(message);
};

export default { data, execute };
