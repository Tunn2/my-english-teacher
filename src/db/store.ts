import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export type Correction = { said: string; better: string; why: string };

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DB_PATH = process.env.TUTOR_DB ?? join(PROJECT_ROOT, "data", "tutor.db");

let db: DatabaseSync | null = null;

function open(): DatabaseSync {
  if (db) return db;
  if (DB_PATH !== ":memory:") mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      profile     TEXT NOT NULL DEFAULT '',
      first_seen  TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id    TEXT NOT NULL,
      channel_id  TEXT NOT NULL,
      mode        TEXT NOT NULL,
      started_at  TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at    TEXT
    );

    -- user_id NULL = the tutor
    CREATE TABLE IF NOT EXISTS messages (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id  INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id     TEXT,
      content     TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS messages_by_user ON messages(user_id, session_id);

    CREATE TABLE IF NOT EXISTS corrections (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id  INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id     TEXT NOT NULL,
      said        TEXT NOT NULL,
      better      TEXT NOT NULL,
      why         TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS corrections_by_user ON corrections(user_id, session_id);

    -- Per-person vocabulary notebook, reviewed with Leitner boxes (1–5).
    CREATE TABLE IF NOT EXISTS vocab (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         TEXT NOT NULL,
      phrase          TEXT NOT NULL COLLATE NOCASE,
      meaning_en      TEXT NOT NULL,
      meaning_native  TEXT NOT NULL DEFAULT '',
      example         TEXT NOT NULL DEFAULT '',
      box             INTEGER NOT NULL DEFAULT 1,
      due_at          TEXT NOT NULL DEFAULT (datetime('now')),
      correct         INTEGER NOT NULL DEFAULT 0,
      wrong           INTEGER NOT NULL DEFAULT 0,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, phrase)
    );

  `);
  return db;
}

// ---- users ----------------------------------------------------------------

export type User = { id: string; name: string; profile: string };

export function upsertUser(id: string, name: string): void {
  open()
    .prepare(
      `INSERT INTO users (id, name) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = datetime('now')`,
    )
    .run(id, name);
}

export function getUser(id: string): User | null {
  const row = open().prepare("SELECT id, name, profile FROM users WHERE id = ?").get(id);
  return (row as User | undefined) ?? null;
}

export function setProfile(id: string, profile: string): void {
  open().prepare("UPDATE users SET profile = ? WHERE id = ?").run(profile, id);
}

/** Delete everything stored about a person. Returns true if they existed. */
export function forgetUser(id: string): boolean {
  const d = open();
  d.exec("BEGIN");
  try {
    // Sessions where nobody else spoke: delete them whole, including the
    // tutor's replies (which mention this person by name).
    d.prepare(
      `DELETE FROM sessions
       WHERE id IN (SELECT DISTINCT session_id FROM messages WHERE user_id = ?)
         AND id NOT IN (SELECT DISTINCT session_id FROM messages
                        WHERE user_id IS NOT NULL AND user_id != ?)`,
    ).run(id, id);
    // Shared sessions: remove only this person's own lines and corrections.
    d.prepare("DELETE FROM messages WHERE user_id = ?").run(id);
    d.prepare("DELETE FROM corrections WHERE user_id = ?").run(id);
    d.prepare("DELETE FROM vocab WHERE user_id = ?").run(id);
    const existed = d.prepare("DELETE FROM users WHERE id = ?").run(id).changes > 0;
    d.exec("COMMIT");
    return existed;
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

// ---- sessions & messages --------------------------------------------------

export function startSession(guildId: string, channelId: string, mode: string): number {
  const result = open()
    .prepare("INSERT INTO sessions (guild_id, channel_id, mode) VALUES (?, ?, ?)")
    .run(guildId, channelId, mode);
  return Number(result.lastInsertRowid);
}

export function endSession(sessionId: number): void {
  open()
    .prepare("UPDATE sessions SET ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL")
    .run(sessionId);
}

export function addMessage(sessionId: number, userId: string | null, content: string): void {
  open()
    .prepare("INSERT INTO messages (session_id, user_id, content) VALUES (?, ?, ?)")
    .run(sessionId, userId, content);
}

export function addCorrections(sessionId: number, userId: string, list: Correction[]): void {
  const stmt = open().prepare(
    "INSERT INTO corrections (session_id, user_id, said, better, why) VALUES (?, ?, ?, ?, ?)",
  );
  for (const c of list) stmt.run(sessionId, userId, c.said, c.better, c.why ?? "");
}

export function getSessionMessages(sessionId: number, userId: string): string[] {
  return open()
    .prepare("SELECT content FROM messages WHERE session_id = ? AND user_id = ? ORDER BY id")
    .all(sessionId, userId)
    .map((r: any) => r.content as string);
}

export function getSessionCorrections(sessionId: number, userId: string): Correction[] {
  return open()
    .prepare(
      "SELECT said, better, why FROM corrections WHERE session_id = ? AND user_id = ? ORDER BY id",
    )
    .all(sessionId, userId) as unknown as Correction[];
}

// ---- progress -------------------------------------------------------------

export type Progress = {
  sessions: number;
  sentences: number;
  mistakes: number;
  lastSession: { sentences: number; mistakes: number } | null;
  recent: Correction[];
};

export function getProgress(userId: string): Progress {
  const d = open();
  const totals = d
    .prepare(
      `SELECT
         (SELECT COUNT(DISTINCT session_id) FROM messages WHERE user_id = ?) AS sessions,
         (SELECT COUNT(*) FROM messages WHERE user_id = ?)                    AS sentences,
         (SELECT COUNT(*) FROM corrections WHERE user_id = ?)                 AS mistakes`,
    )
    .get(userId, userId, userId) as any;

  const last = d
    .prepare("SELECT MAX(session_id) AS id FROM messages WHERE user_id = ?")
    .get(userId) as any;

  let lastSession: Progress["lastSession"] = null;
  if (last?.id != null) {
    const row = d
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM messages WHERE user_id = ? AND session_id = ?)    AS sentences,
           (SELECT COUNT(*) FROM corrections WHERE user_id = ? AND session_id = ?) AS mistakes`,
      )
      .get(userId, last.id, userId, last.id) as any;
    lastSession = { sentences: Number(row.sentences), mistakes: Number(row.mistakes) };
  }

  const recent = d
    .prepare(
      "SELECT said, better, why FROM corrections WHERE user_id = ? ORDER BY id DESC LIMIT 10",
    )
    .all(userId) as unknown as Correction[];

  return {
    sessions: Number(totals.sessions),
    sentences: Number(totals.sentences),
    mistakes: Number(totals.mistakes),
    lastSession,
    recent,
  };
}

// ---- vocabulary notebook --------------------------------------------------

export type Vocab = {
  id: number;
  phrase: string;
  meaning_en: string;
  meaning_native: string;
  example: string;
  box: number;
  correct: number;
  wrong: number;
};

/** Days until the next review after landing in each box (index = box). */
const BOX_INTERVAL_DAYS = [0, 0, 1, 3, 7, 14];
export const MASTERED_BOX = 5;

/** Save a word for a person. Returns false if they already have it. */
export function addVocab(
  userId: string,
  v: { phrase: string; meaning_en: string; meaning_native: string; example: string },
): boolean {
  const result = open()
    .prepare(
      `INSERT INTO vocab (user_id, phrase, meaning_en, meaning_native, example)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, phrase) DO NOTHING`,
    )
    .run(userId, v.phrase.trim(), v.meaning_en, v.meaning_native, v.example);
  return result.changes > 0;
}

const VOCAB_COLS = "id, phrase, meaning_en, meaning_native, example, box, correct, wrong";

export function listVocab(userId: string, limit = 15): Vocab[] {
  return open()
    .prepare(`SELECT ${VOCAB_COLS} FROM vocab WHERE user_id = ? ORDER BY id DESC LIMIT ?`)
    .all(userId, limit) as unknown as Vocab[];
}

export function vocabStats(userId: string): { total: number; mastered: number; due: number } {
  const row = open()
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(box >= ?) AS mastered,
              SUM(due_at <= datetime('now')) AS due
       FROM vocab WHERE user_id = ?`,
    )
    .get(MASTERED_BOX, userId) as any;
  return { total: Number(row.total), mastered: Number(row.mastered ?? 0), due: Number(row.due ?? 0) };
}

/** Pick words to quiz: due words first (lowest box first), then the most-missed ones. */
export function pickQuizVocab(userId: string, n: number): Vocab[] {
  return open()
    .prepare(
      `SELECT ${VOCAB_COLS} FROM vocab WHERE user_id = ?
       ORDER BY (due_at <= datetime('now')) DESC, box ASC, (wrong - correct) DESC, RANDOM()
       LIMIT ?`,
    )
    .all(userId, n) as unknown as Vocab[];
}

/** Move a word up a box when answered correctly, back to box 1 when wrong. */
export function recordQuizResult(vocabId: number, correct: boolean): void {
  const d = open();
  const row = d.prepare("SELECT box FROM vocab WHERE id = ?").get(vocabId) as any;
  if (!row) return;
  const box = correct ? Math.min(MASTERED_BOX, Number(row.box) + 1) : 1;
  d.prepare(
    `UPDATE vocab SET box = ?, due_at = datetime('now', ?),
       correct = correct + ?, wrong = wrong + ? WHERE id = ?`,
  ).run(box, `+${BOX_INTERVAL_DAYS[box]} days`, correct ? 1 : 0, correct ? 0 : 1, vocabId);
}

/** Every phrase in a person's notebook (to avoid teaching the same word twice). */
export function allPhrases(userId: string): string[] {
  return open()
    .prepare("SELECT phrase FROM vocab WHERE user_id = ? ORDER BY id DESC")
    .all(userId)
    .map((r: any) => r.phrase as string);
}

