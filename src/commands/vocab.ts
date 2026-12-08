import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags } from "../voice/session.ts";
import { listVocab, MASTERED_BOX, vocabStats } from "../db/store.ts";

export const data = new SlashCommandBuilder()
  .setName("vocab")
  .setDescription("Show your vocabulary notebook (or a friend's)")
  .addUserOption((option) =>
    option.setName("user").setDescription("Whose notebook (default: you)").setRequired(false),
  );

/** ●●●○○ shows how well a word is learned (Leitner box 1–5). */
const meter = (box: number) => "●".repeat(box) + "○".repeat(MASTERED_BOX - box);

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const target = interaction.options.getUser("user") ?? interaction.user;
  const stats = vocabStats(target.id);
  if (stats.total === 0) {
    await interaction.reply({
      flags: replyFlags(interaction.guildId),
      content:
      `📒 **${target.displayName}**'s notebook is empty. Keep talking with the tutor and useful words will be saved here automatically!`,
    });
    return;
  }

  const words = listVocab(target.id, 15);
  const embed = new EmbedBuilder()
    .setTitle(`📒 ${target.displayName}'s vocabulary notebook`)
    .setColor(0xe67e22)
    .setDescription(
      words
        .map(
          (w) =>
            `${meter(w.box)} **${w.phrase}** — ${w.meaning_en}` +
            (w.meaning_native ? `\n   _${w.meaning_native}_` : "") +
            (w.example ? `\n   “${w.example}”` : ""),
        )
        .join("\n")
        .slice(0, 4000),
    )
    .setFooter({
      text: `${stats.total} words · ${stats.mastered} mastered · ${stats.due} to review today — use /quiz to practise`,
    });

  await interaction.reply({ embeds: [embed], flags: replyFlags(interaction.guildId) });
};

export default { data, execute };
