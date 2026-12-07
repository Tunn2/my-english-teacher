import { REST, Routes } from "discord.js";
import { existsSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import dotenv from "dotenv";
dotenv.config();

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;

if (!TOKEN || !CLIENT_ID) {
  throw new Error(
    "Missing env vars: DISCORD_TOKEN and/or DISCORD_CLIENT_ID (check .env).",
  );
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const commandsPath = join(__dirname, "src", "commands");
if (!existsSync(commandsPath)) {
  throw new Error(`Commands folder not found at: ${commandsPath}`);
}

const commandFiles = readdirSync(commandsPath).filter(
  (file) => file.endsWith(".ts") && file !== "index.ts",
);

const commands: any[] = [];

for (const file of commandFiles) {
  const filePath = join(commandsPath, file);
  const command = await import(filePath);
  commands.push(command.data.toJSON());
}

const rest = new REST({ version: "10" }).setToken(TOKEN);

try {
  console.log("Started refreshing application (/) commands.");

  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });

  console.log("Successfully reloaded application (/) commands.");
} catch (error) {
  console.error(error);
}
