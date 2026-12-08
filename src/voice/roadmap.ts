import { EmbedBuilder } from "discord.js";
import { findScenario } from "../ai/scenarios.ts";
import type { Assessment, RoadmapStep } from "../db/store.ts";

const KIND_ICON = { learn: "📚", scenario: "🎭", quiz: "🧩", talk: "🗣" } as const;

/** The command (or action) that completes a step, e.g. "/learn travel". */
export function stepAction(step: RoadmapStep): string {
  switch (step.kind) {
    case "learn":
      return `\`/learn ${step.target || "<topic>"}\``;
    case "scenario": {
      const sc = findScenario(step.target);
      return `\`/scenario\` → ${sc ? `${sc.emoji} ${sc.name}` : step.target}`;
    }
    case "quiz":
      return "`/quiz`";
    case "talk":
      return `talk with the tutor${step.target ? ` about **${step.target}**` : ""}`;
  }
}

export function stepLine(step: RoadmapStep): string {
  return `${KIND_ICON[step.kind]} ${step.description} → ${stepAction(step)}`;
}

/** "Week 1: Week 1: Past tense" → "Past tense" */
export const cleanWeekTitle = (t: string) => t.replace(/^(week\s*\d+\s*[:\-–]\s*)+/i, "").trim() || t;

const bar = (n: number) => "▰".repeat(n) + "▱".repeat(5 - n);

export function assessmentEmbed(name: string, a: Assessment, previousLevel?: string): EmbedBuilder {
  const change = previousLevel && previousLevel !== a.level ? ` (was ${previousLevel})` : "";
  return new EmbedBuilder()
    .setTitle(`🎓 ${name}'s English level: ${a.level}${change}`)
    .setColor(0x8e44ad)
    .setDescription(a.summary || "Test complete.")
    .addFields(
      {
        name: "Skills",
        value: [
          `🗣 Speaking   ${bar(a.scores.speaking)}`,
          `📐 Grammar    ${bar(a.scores.grammar)}`,
          `📚 Vocabulary ${bar(a.scores.vocabulary)}`,
          `🎧 Listening  ${bar(a.scores.listening)}`,
        ].join("\n"),
      },
      { name: "💪 Strengths", value: a.strengths.map((s) => `• ${s}`).join("\n").slice(0, 1024) || "–", inline: true },
      { name: "🎯 Work on", value: a.weaknesses.map((s) => `• ${s}`).join("\n").slice(0, 1024) || "–", inline: true },
    )
    .setFooter({ text: "Estimated by the AI tutor: a guide, not an official exam result." });
}

export function roadmapEmbed(name: string, level: string | null, steps: RoadmapStep[]): EmbedBuilder {
  const done = steps.filter((s) => s.done_at).length;
  const next = steps.find((s) => !s.done_at);
  const embed = new EmbedBuilder()
    .setTitle(`🗺️ ${name}'s learning roadmap${level ? ` (level ${level})` : ""}`)
    .setColor(0x27ae60)
    .setDescription(
      next
        ? `**Next step:** ${stepLine(next)}\n\nProgress: **${done}/${steps.length}** steps done`
        : `🎉 **All ${steps.length} steps done!** Take \`/level-test\` again to see how much you've improved.`,
    );
  const weeks = [...new Set(steps.map((s) => s.week))];
  for (const w of weeks.slice(0, 6)) {
    const weekSteps = steps.filter((s) => s.week === w);
    const weekDone = weekSteps.every((s) => s.done_at);
    embed.addFields({
      name: `${weekDone ? "✅" : "📅"} Week ${w}: ${cleanWeekTitle(weekSteps[0].week_title)}`,
      value: weekSteps
        .map((s) => `${s.done_at ? "✅" : s === next ? "👉" : "⬜"} ${KIND_ICON[s.kind]} ${s.description}`)
        .join("\n")
        .slice(0, 1024),
    });
  }
  return embed;
}
