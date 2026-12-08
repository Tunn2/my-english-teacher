import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags } from "../voice/session.ts";
import { fixedMistakes, getProgress, getUser, topProblemWords } from "../db/store.ts";

export const data = new SlashCommandBuilder()
  .setName("progress")
  .setDescription("See your English practice progress (or a friend's)")
  .addUserOption((option) =>
    option
      .setName("user")
      .setDescription("Whose progress to show (default: you)")
      .setRequired(false),
  );

const per10 = (mistakes: number, sentences: number) =>
  sentences === 0 ? "–" : ((mistakes / sentences) * 10).toFixed(1);

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const target = interaction.options.getUser("user") ?? interaction.user;
  const user = getUser(target.id);
  const p = getProgress(target.id);

  if (!user || p.sentences === 0) {
    await interaction.reply({
      flags: replyFlags(interaction.guildId),
      content:
      `No practice saved for **${target.displayName}** yet. Join a voice channel and run /join-channel to start!`,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle(`📈 ${user.name}'s progress`)
    .setColor(0x2ecc71)
    .addFields(
      { name: "Sessions", value: String(p.sessions), inline: true },
      { name: "Sentences spoken", value: String(p.sentences), inline: true },
      {
        name: "Mistakes per 10 sentences",
        value: p.lastSession
          ? `Last session: **${per10(p.lastSession.mistakes, p.lastSession.sentences)}**\nOverall: ${per10(p.mistakes, p.sentences)}`
          : per10(p.mistakes, p.sentences),
        inline: true,
      },
    );

  if (user.profile.trim()) {
    embed.addFields({ name: "🧠 What the tutor remembers", value: user.profile.slice(0, 1024) });
  }
  if (p.recent.length > 0) {
    embed.addFields({
      name: "✏️ Recent corrections",
      value: p.recent
        .map((c) => `~~${c.said}~~ → **${c.better}**`)
        .join("\n")
        .slice(0, 1024),
    });
  }
  const fixed = fixedMistakes(target.id);
  if (fixed > 0) {
    embed.addFields({ name: "🔁 Mistakes fixed in drills", value: `${fixed} (practise more with /mistakes)`, inline: true });
  }
  const hard = topProblemWords(target.id);
  if (hard.length > 0) {
    embed.addFields({
      name: "🎙 Words to practise saying",
      value: hard.map((w) => `**${w.word}** ×${w.times}`).join(" · ") + "\n_Practise them with /shadow_",
    });
  }

  await interaction.reply({ embeds: [embed], flags: replyFlags(interaction.guildId) });
};

export default { data, execute };
