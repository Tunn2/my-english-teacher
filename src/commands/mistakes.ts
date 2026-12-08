import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("mistakes")
  .setDescription("Practise your own past mistakes out loud (made from your corrections)")
  .addIntegerOption((option) =>
    option.setName("exercises").setDescription("How many exercises (default 5)").setMinValue(1).setMaxValue(8).setRequired(false),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const session = interaction.guildId ? sessions.get(interaction.guildId) : null;
  if (!session) {
    await interaction.reply({
      content: "This is a spoken exercise. Join a voice channel and use /join-channel first.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const count = interaction.options.getInteger("exercises") ?? 5;
  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });
  const { message } = await session.startDrill(interaction.user.id, count);
  await interaction.editReply(message);
};

export default { data, execute };
