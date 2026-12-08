import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { MODES, type Mode } from "../ai/prompts.ts";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("mode")
  .setDescription("Switch the tutor between friend and teacher mode")
  .addStringOption((option) =>
    option
      .setName("mode")
      .setDescription("friend = casual chat, teacher = corrects everything")
      .setRequired(true)
      .addChoices(...MODES.map((m) => ({ name: m, value: m }))),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const session = interaction.guildId ? sessions.get(interaction.guildId) : null;
  if (!session) {
    await interaction.reply({
      content: "No active session. Use /join-channel first.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const mode = interaction.options.getString("mode", true) as Mode;
  session.setMode(mode);
  await interaction.reply({ content: `Switched to **${mode}** mode.`, flags: replyFlags(interaction.guildId) });
};

export default { data, execute };
