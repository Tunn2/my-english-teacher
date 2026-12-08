import {
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { findScenario, SCENARIOS } from "../ai/scenarios.ts";
import { replyFlags, sessions } from "../voice/session.ts";

export const data = new SlashCommandBuilder()
  .setName("scenario")
  .setDescription("Start a role-play (job interview, café, doctor…) or end it")
  .addStringOption((option) =>
    option
      .setName("situation")
      .setDescription("Which situation to practise")
      .setRequired(true)
      .addChoices(
        ...SCENARIOS.map((s) => ({ name: `${s.emoji} ${s.name}`, value: s.id })),
        { name: "⏹ End the role-play", value: "off" },
      ),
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

  const choice = interaction.options.getString("situation", true);
  if (choice === "off") {
    if (!session.currentScenario) {
      await interaction.reply({ content: "No role-play is running.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.reply({ content: "⏹ Ending the role-play. Useful phrases are coming up…", flags: replyFlags(interaction.guildId) });
    session.setScenario(null).catch((err) => console.error("Ending scenario failed:", err));
    return;
  }

  const scenario = findScenario(choice);
  if (!scenario) {
    await interaction.reply({ content: "Unknown situation.", flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({ content: `🎭 Starting role-play: **${scenario.emoji} ${scenario.name}**`, flags: replyFlags(interaction.guildId) });
  session.setScenario(scenario).catch((err) => console.error("Starting scenario failed:", err));
};

export default { data, execute };
