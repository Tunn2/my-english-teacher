import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("shadow")
  .setDescription("Pronunciation practice: repeat sentences after the tutor and see which words were unclear")
  .addStringOption((option) =>
    option.setName("topic").setDescription("Topic for the sentences, e.g. travel, work (optional)").setMaxLength(60).setRequired(false),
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

  const topic = interaction.options.getString("topic")?.trim() ?? "";
  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });
  const { message } = await session.startShadow(interaction.user.id, topic);
  await interaction.editReply(message);
};

export default { data, execute };
