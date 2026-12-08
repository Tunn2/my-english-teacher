import "dotenv/config";
import {
  Client,
  Collection,
  Events,
  GatewayIntentBits,
} from "discord.js";
import { warmUp } from "./ai/ai.ts";
import {
  forgetMe,
  joinVoiceChannel as joinVoiceChannelCommand,
  learn,
  levelTest,
  mistakes,
  shadow,
  roadmap,
  leave,
  mode,
  progress,
  quiz,
  scenario,
  test,
  vocab,
  youtube,
} from "./commands/index.ts";
import { deliverSummaries, sessions } from "./voice/session.ts";

const commands = new Collection<string, any>();
commands.set(test.data.name, test);
commands.set(youtube.data.name, youtube);
commands.set(joinVoiceChannelCommand.data.name, joinVoiceChannelCommand);
commands.set(mode.data.name, mode);
commands.set(leave.data.name, leave);
commands.set(progress.data.name, progress);
commands.set(forgetMe.data.name, forgetMe);
commands.set(scenario.data.name, scenario);
commands.set(vocab.data.name, vocab);
commands.set(quiz.data.name, quiz);
commands.set(learn.data.name, learn);
commands.set(levelTest.data.name, levelTest);
commands.set(roadmap.data.name, roadmap);
commands.set(mistakes.data.name, mistakes);
commands.set(shadow.data.name, shadow);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const command = commands.get(interaction.commandName);
  if (!command) return;

  try {
    await command.execute(interaction);
  } catch (error) {
    console.error(error);

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({
        content: "There was an error while executing this command!",
      });
    } else {
      await interaction.reply({
        content: "There was an error while executing this command!",
      });
    }
  }
});

// End the session automatically when the last person leaves the tutor's voice channel.
client.on(Events.VoiceStateUpdate, async (oldState) => {
  const session = sessions.get(oldState.guild.id);
  if (!session || session.isStopping) return;
  if (oldState.channelId !== session.channelId) return;

  const channel = oldState.guild.channels.cache.get(session.channelId);
  const humansLeft =
    channel && "members" in channel && channel.isVoiceBased()
      ? channel.members.filter((m) => !m.user.bot).size
      : 0;
  if (humansLeft > 0) return;

  try {
    const results = await session.stop();
    await deliverSummaries(session, results, "👋 Everyone left, so I ended the session. Here's how everyone did:");
  } catch (err) {
    console.error("Auto-ending session failed:", err);
  }
});

client.once(Events.ClientReady, (c) => {
  warmUp().catch((err) => console.error("Warm-up failed:", err));
  console.log(`✅ Logged in as ${c.user.tag}. Use /join-channel in Discord to start practising.`);
  if (process.env.AUDIO_PROVIDER === "openai" && !process.env.OPENAI_API_KEY) console.warn("⚠️ AUDIO_PROVIDER=openai but OPENAI_API_KEY is missing in .env");
});

client.login(process.env.DISCORD_TOKEN);
