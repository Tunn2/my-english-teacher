import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";
import { learnWords } from "../ai/ai.ts";
import { addVocab, allPhrases, completeStep, getUser, nextStep, upsertUser } from "../db/store.ts";
import { stepAction } from "../voice/roadmap.ts";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("learn")
  .setDescription("Learn new words about a topic (saved to your notebook)")
  .addStringOption((option) =>
    option
      .setName("topic")
      .setDescription('Any topic, e.g. "travel", "job interview", "cooking", "feelings"')
      .setRequired(true)
      .setMaxLength(60),
  )
  .addIntegerOption((option) =>
    option
      .setName("words")
      .setDescription("How many words (default 5)")
      .setMinValue(3)
      .setMaxValue(8)
      .setRequired(false),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const topic = interaction.options.getString("topic", true).trim();
  const count = interaction.options.getInteger("words") ?? 5;
  const user = interaction.user;
  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });

  const name =
    (interaction.member && "displayName" in interaction.member
      ? (interaction.member.displayName as string)
      : null) ?? user.displayName;
  upsertUser(user.id, name);

  // Match the learner's level (from memory notes) and skip words they already have.
  const words = await learnWords(topic, count, getUser(user.id)?.profile ?? "", allPhrases(user.id));
  const saved = words.filter((w) => addVocab(user.id, w));
  if (saved.length === 0) {
    await interaction.editReply(`Sorry, I couldn't find new words about "${topic}". Try another topic!`);
    return;
  }

  const session = interaction.guildId ? sessions.get(interaction.guildId) : null;
  const step = completeStep(user.id, "learn", topic);
  const next = step ? nextStep(user.id) : null;
  const embed = new EmbedBuilder()
    .setTitle(`📚 ${saved.length} new words about "${topic}" for ${name}`)
    .setColor(0x3498db)
    .setDescription(
      saved
        .map(
          (w, i) =>
            `**${i + 1}. ${w.phrase}** — ${w.meaning_en}` +
            (w.meaning_native ? `\n   _${w.meaning_native}_` : "") +
            (w.example ? `\n   “${w.example}”` : ""),
        )
        .join("\n")
        .slice(0, 4000),
    )
    .setFooter({
      text: session
        ? "📒 Saved to your notebook. Try to use them while we talk. Then test yourself with /quiz!"
        : "📒 Saved to your notebook. Join a voice channel with /join-channel to practise them, and use /quiz to test yourself.",
    });
  if (step) {
    embed.addFields({
      name: "✅ Roadmap step done",
      value: `${step.description}${next ? `\n👉 Next: ${stepAction(next)}` : "\n🎉 Roadmap complete!"}`,
    });
  }
  await interaction.editReply({ embeds: [embed] });

  session?.startLearning(user.id, topic, saved).catch((err) => console.error("Teaching words failed:", err));
};

export default { data, execute };
