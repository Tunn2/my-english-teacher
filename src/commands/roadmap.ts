import {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
} from "discord.js";
import { replyFlags } from "../voice/session.ts";
import { buildRoadmap } from "../ai/ai.ts";
import { getRoadmap, latestAssessment, saveRoadmap } from "../db/store.ts";
import { roadmapEmbed } from "../voice/roadmap.ts";

export const data = new SlashCommandBuilder()
  .setName("roadmap")
  .setDescription("See your learning roadmap and your next step (or a friend's)")
  .addUserOption((option) =>
    option.setName("user").setDescription("Whose roadmap (default: you)").setRequired(false),
  );

export const execute = async (interaction: ChatInputCommandInteraction) => {
  const target = interaction.options.getUser("user") ?? interaction.user;
  const isSelf = target.id === interaction.user.id;
  const assessment = latestAssessment(target.id);

  if (!assessment) {
    await interaction.reply({
      flags: replyFlags(interaction.guildId),
      content:
      isSelf
        ? "🗺️ You don't have a roadmap yet. Join a voice channel, run `/join-channel`, then `/level-test`. After the test I'll build a 4-week plan for you."
        : `🗺️ **${target.displayName}** hasn't taken the level test yet.`,
    });
    return;
  }

  await interaction.deferReply({ flags: replyFlags(interaction.guildId) });
  let steps = getRoadmap(target.id);
  // The test was done but building the plan failed earlier → try again now.
  if (steps.length === 0) {
    try {
      saveRoadmap(target.id, await buildRoadmap(assessment));
      steps = getRoadmap(target.id);
    } catch (err) {
      console.error("Rebuilding roadmap failed:", err);
    }
  }
  if (steps.length === 0) {
    await interaction.editReply("Sorry, I couldn't build the roadmap right now. Please try `/roadmap` again in a minute.");
    return;
  }
  await interaction.editReply({ embeds: [roadmapEmbed(target.displayName, assessment.level, steps)] });
};

export default { data, execute };
