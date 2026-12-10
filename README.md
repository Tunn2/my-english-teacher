# My English Teacher 🗣️

A Discord bot you practise English with **by voice**. Join a voice channel, run
`/join-channel`, and talk. The bot listens, replies out loud like a friend or a
teacher, and posts your mistakes with corrections in the text channel.

All the AI runs **locally on your Mac**: speech recognition, the "brain" and the
voice. It's free, needs no API keys, and conversations never leave your computer.

```
 You speak in Discord ──► Whisper (speech → text)
                              │
                              ▼
                   Gemma via Ollama (reply + corrections)
                              │
          ┌───────────────────┴───────────────────┐
          ▼                                       ▼
 Kokoro (text → natural voice)         Text channel: what you said,
 played back in the voice channel      the reply, ✏️ corrections
```

## Features

- **Two personas**:
  - **friend** chats casually and only flags clear mistakes.
  - **teacher** catches every mistake and says the main fix out loud.
  - Switch any time with `/mode`.
- **Practise with friends.** Everyone joins one voice channel. The tutor knows
  who is speaking, answers people by name and keeps corrections separate.
- **Remembers you.** After each session it updates short notes about each
  person (interests, level, weak points) and picks up from there next time.
- **Interrupt any time.** Start talking while the tutor speaks and it stops and
  listens, like a real conversation. Say **"say that again"** to hear the last
  answer again, or **"slower please"** to make the tutor speak slower for the
  rest of the session ("normal speed" switches back).
- **Role-play scenarios.** `/scenario` starts a situation where the tutor plays
  a character: job interview, café, doctor, hotel, small talk, returning an
  item, asking for directions, or booking a table. When it ends you get a list
  of useful phrases, with translations, saved to the notebook of everyone who
  took part.
- **Level test and personal roadmap.** `/level-test` is a spoken interview of
  about 10 minutes. Ten questions get harder step by step (from A1 to C1),
  including two listening tasks. It stops kindly when the questions get too
  hard. You get an estimated CEFR level, scores for speaking, grammar,
  vocabulary and listening, and your strengths and weak points. The bot then
  builds a **4-week roadmap** from things it can do (`/learn` topics,
  role-plays, quizzes and conversation goals). Steps tick off automatically when
  you do them, and the tutor steers the conversation toward your current goal.
- **Learn new words from day one.** `/learn <topic>` teaches you 5 new words
  about any topic (travel, cooking, job interview…), matched to your level and
  skipping words you already have. In a voice session the tutor explains them
  out loud and keeps using them in the conversation until you've used each one
  yourself (🎯 in the chat).
- **Vocabulary notebook.** Words you were missing or used wrongly (for example
  "the place where you borrow books" gives "library", and "I was very worry"
  gives "worried") are saved automatically per person, with a simple English
  meaning and a translation into your language.
- **Spoken quiz.** `/quiz` tests your notebook words out loud and is forgiving
  of speech-recognition slips. It uses spaced repetition (Leitner boxes), so
  words you miss come back sooner and words you know come back later.
- **Mistake drill.** `/mistakes` turns your own saved corrections into short
  spoken exercises: fix your old sentence ("I go to school yesterday", how do we
  say that correctly?) or answer a question using the right form. Mistakes you
  made several times come first, and a mistake you fix twice won't be asked
  again.
- **Pronunciation practice.** `/shadow [topic]`: the tutor says a sentence a
  little slowly, you repeat it, and it checks word by word what it understood
  (for example *think* heard as "sink"). Unclear words get a short tip and one
  retry, and they come back in later sentences. Sentences focus on sounds that
  are hard for speakers of your language (`NATIVE_LANGUAGE`).
- **Progress tracking.** `/progress` shows sessions, sentences spoken, mistakes
  per 10 sentences, and recent corrections.
- **Per-person summary** when the session ends.
- **Natural voice.** Kokoro neural TTS, streamed sentence by sentence so the bot
  starts talking quickly.
- **Robust listening.** Loudness check, voice-activity detection and a
  hallucination filter stop background noise from turning into made-up words.
- **Private sessions.** `/join-channel private:True` posts nothing in the server
  chat. Each person gets their own transcript, corrections and results by DM,
  and command replies are only visible to the person who ran them.
- **Privacy.** Data stays in a local SQLite file, and `/forget-me` deletes
  everything about you.

## Commands

| Command | What it does |
|---|---|
| `/join-channel [channel] [mode] [scenario] [private]` | Join your voice channel and start a session (`friend` or `teacher`, default `friend`), optionally straight into a role-play. `private: True` keeps the conversation out of the chat (see below) |
| `/mode friend\|teacher` | Switch persona mid-session |
| `/scenario <situation>\|off` | Start a role-play, or end it and get useful phrases |
| `/level-test` | Spoken placement test (about 10 min): your level, strengths, weak points, and a 4-week roadmap |
| `/roadmap [user]` | Show your roadmap, progress and next step (or a friend's) |
| `/learn <topic> [words]` | Learn 3–8 new words about a topic (default 5). Works without a voice session too |
| `/vocab [user]` | Show your vocabulary notebook (or a friend's) |
| `/quiz [questions]` | Spoken quiz on your notebook words (default 5 questions) |
| `/mistakes [exercises]` | Spoken drill made from your own past mistakes (default 5) |
| `/shadow [topic]` | Pronunciation practice: repeat 5 sentences and see which words were unclear |
| `/leave` | End the session and post a summary for each person |
| `/progress [user]` | Show your progress (or a friend's) |
| `/forget-me` | Delete everything saved about you |

You can also just **say** these while talking:

| Say | What happens |
|---|---|
| "Say that again", "Sorry?", "Pardon?", "Repeat please" | The tutor repeats its last answer |
| "Slower please", "Too fast", "Slow down" | It repeats the answer slower and stays slower for the session |
| "Normal speed", "Faster please" | Back to normal speed |
| "Stop the quiz" / "Stop the test" / "Stop the drill" / "Stop the practice" | Ends a running quiz, level test, drill or shadowing early (a level test with 3+ answers is still assessed) |

The session also ends by itself when everyone leaves the voice channel.

## Requirements

- **macOS on Apple Silicon.** It's tested on an M4 Pro with 24 GB RAM. Plan for
  at least 16 GB, because the language model alone uses about 8 GB.
- **Node.js 22.18+.** It runs the TypeScript files directly and uses the
  built-in `node:sqlite`.
- **[Homebrew](https://brew.sh)**
- About **10 GB of free disk space** for the models.

## Setup

### 1. Install the tools

```bash
brew install whisper-cpp ollama
brew services start ollama          # runs Ollama in the background
ollama pull gemma3:12b              # the tutor's "brain" (~8 GB)
npm install                         # also installs Kokoro (voice)
```

### 2. Download the speech models

```bash
mkdir -p models && cd models
# Speech recognition (~570 MB)
curl -LO https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
# Voice activity detection (~1 MB)
curl -LO https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin
cd ..
```

Kokoro's voice model (~80 MB) downloads automatically on the first run.

### 3. Create the Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications)
   and choose **New Application**.
2. Under **Bot**, choose **Reset Token** and copy it. Keep it secret.
3. Under **General Information**, copy the **Application ID**.
4. Under **OAuth2 → URL Generator**:
   - Tick the scopes `bot` and `applications.commands`.
   - Tick the permissions **View Channels**, **Send Messages**, **Embed Links**,
     **Connect** and **Speak**.
   - Open the generated URL to invite the bot to your server.

### 4. Configure

```bash
cp .env.example .env
```

Fill in at least:

```env
DISCORD_TOKEN=your-bot-token
DISCORD_CLIENT_ID=your-application-id
```

### 5. Run

```bash
node build.ts     # register the slash commands (once, and after adding commands)
npm start
```

You should see `✅ Logged in as …`. Join a voice channel in Discord, run
`/join-channel`, and say hello!

## Configuration

Everything is optional except the Discord settings. Set these in `.env`.

| Variable | Default | Description |
|---|---|---|
| `DISCORD_TOKEN` | — | Bot token (required) |
| `DISCORD_CLIENT_ID` | — | Application ID (required, used by `build.ts`) |
| **Brain** | | |
| `LLM_BASE_URL` | `http://localhost:11434/v1` | Any OpenAI-compatible chat server |
| `LLM_MODEL` | `gemma3:12b` | Model that writes the replies and corrections |
| `LLM_API_KEY` | `ollama` | Only needed for non-local servers |
| **Voice** | | |
| `TTS_ENGINE` | `kokoro` | `kokoro` (natural) or `say` (macOS built-in) |
| `KOKORO_VOICE` | `af_heart` | e.g. `af_bella`, `am_michael`, `bf_emma`, `bm_george` |
| `KOKORO_SPEED` | `1.0` | Lower is slower |
| `KOKORO_PAUSE_MS` | `200` | Pause between sentences |
| `SAY_VOICE` / `SAY_RATE` | `Samantha` / `165` | Only used when `TTS_ENGINE=say` |
| **Listening** | | |
| `WHISPER_MODEL` | `models/ggml-large-v3-turbo-q5_0.bin` | Smaller models (e.g. `ggml-base.en.bin`) are faster but less accurate |
| `WHISPER_VAD_MODEL` | `models/ggml-silero-v5.1.2.bin` | Voice activity detection model |
| `WHISPER_BIN` | `whisper-cli` | Path to the whisper.cpp binary |
| `DEBUG_AUDIO` | off | `1` saves what the bot heard to `data/debug-audio/`. This records everyone's voice, so use it only for troubleshooting. |
| **Learning** | | |
| `NATIVE_LANGUAGE` | `Vietnamese` | Language for vocabulary meanings and useful-phrase translations |
| **Other** | | |
| `TUTOR_DB` | `data/tutor.db` | Where conversations and progress are stored |
| `AUDIO_PROVIDER` | `local` | `openai` uses OpenAI's cloud speech instead (needs `OPENAI_API_KEY`, plus optional `OPENAI_STT_MODEL`, `OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE`) |

## Project structure

```
src/
├── index.ts                  Discord client, command routing, auto-end when the channel empties
├── commands/                 One file per slash command (join-channel, mode, scenario, learn,
│                             vocab, quiz, mistakes, shadow, level-test, roadmap, progress,
│                             leave, forget-me)
├── voice/
│   ├── session.ts            One tutoring session: turn queue, barge-in, role-play, saving, summaries
│   ├── commands.ts           Spoken requests ("say that again", "slower please", "stop the quiz")
│   ├── exercise.ts           Shared shape of one-person spoken exercises
│   ├── quiz.ts               One spoken vocabulary quiz
│   ├── drill.ts              Mistake drill (/mistakes)
│   ├── shadow.ts             Pronunciation practice (/shadow)
│   ├── placement.ts          Level-test questions (A1 → C1, incl. listening)
│   ├── roadmap.ts            Level and roadmap cards, "next step" text
│   └── audio.ts              Discord Opus → PCM decoding, voice meter for interruptions
├── ai/
│   ├── ai.ts                 Replies (LLM), vocabulary, /learn words, quiz and drill grading, shadowing scores, phrases, memory notes, summaries
│   ├── scenarios.ts          Role-play situations
│   ├── local-audio.ts        Whisper (listening), Kokoro and `say` (speaking), noise filtering
│   ├── kokoro-worker.ts      Runs Kokoro in a worker thread so speech generation never blocks playback
│   └── prompts.ts            Friend/teacher personas and memory prompts
└── db/store.ts               SQLite storage: users, sessions, messages, corrections, vocabulary, levels, roadmaps, drill results, pronunciation
build.ts                      Registers slash commands with Discord
```

## Good to know

- **Take turns.** The bot handles one speaker at a time. While it's *thinking*,
  new speech is ignored. While it's *talking*, you can interrupt it, but about
  0.4 s of real speech is needed, so coughs and "mm-hmm" don't stop it.
- **During a quiz, drill, shadowing or level test, only that person is listened to.** In the
  test, you can pause for up to 2 s to think before the bot treats your answer
  as finished.
- **Shadowing checks whether speech recognition understood you,** not your
  accent in detail. Whisper is good at guessing, so it may accept a word that a
  person would find unclear. A low score is a useful signal; a high score means
  you were clear enough to be understood.
- **The level is an estimate by a local AI model,** useful for planning but not
  an official exam result. Retake `/level-test` after finishing your roadmap to
  see your progress (the result shows "was A2" and so on).
- **Expect a reply about 5–7 s after you stop talking.** Most of that time is
  the language model.
- **A lone "Thank you." is ignored** because it's Whisper's most common
  hallucination on silence. Anything longer goes through normally.
- **Whisper sometimes "fixes" grammar as it transcribes** (for example "buyed"
  becomes "buy"), so a few mistakes may slip past the tutor.
- **Your Mac must stay awake** while you practise.

## Privacy

**Private sessions.** Use `/join-channel private:True` when you don't want the
conversation in the server chat:

- Your lines, the tutor's replies, corrections and saved words go **only to you**,
  by DM. In a group, everyone only sees their own.
- General messages (greeting, role-play intro, useful phrases) go to everyone in
  the session by DM.
- Quiz, level-test and roadmap results go to the person who took them.
- Replies to `/quiz`, `/learn`, `/progress`, `/leave` and so on are only visible
  to the person who ran them.
- If someone has DMs turned off, the bot posts one short notice in the channel
  (with nothing from the conversation) explaining how to allow DMs.

The bot still hears everything in the voice channel and still saves your
progress locally. "Private" is about what is shown in Discord.

Everything you say is transcribed and stored locally in `data/tutor.db`, so the
tutor can track progress and remember people. Nothing is sent to external
services with the default settings. Tell friends before they join. The bot also
announces this when a session starts. Anyone can remove their data with
`/forget-me`.

`data/`, `models/` and `.env` are git-ignored and never committed.
