import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dns from "node:dns";
import net from "node:net";
import cors from "cors";
import express from "express";
import { Pool } from "pg";
import { z } from "zod";
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../.env") });

// Prefer IPv4 in environments without a working IPv6 route.
// Disable Node's automatic IPv4/IPv6 address racing so pg uses the first IPv4 result.
dns.setDefaultResultOrder("ipv4first");
if (typeof net.setDefaultAutoSelectFamily === "function") {
  net.setDefaultAutoSelectFamily(false);
}

const app = express();
const port = Number(process.env.PORT ?? 4000);
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl
  ? new Pool({
      connectionString: databaseUrl,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    })
  : null;

app.use(cors({
  origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  credentials: true,
}));
app.use(express.json({ limit: "1mb" }));

const gridSchema = z.array(
  z.array(z.number().int().min(0).max(9)).length(9)
).length(9);
const solutionSchema = z.array(
  z.array(z.number().int().min(1).max(9)).length(9)
).length(9);

const publishSchema = z.object({
  title: z.string().trim().min(3).max(60),
  note: z.string().trim().max(500).default(""),
  difficulty: z.enum(["easy", "medium", "hard", "expert"]),
  puzzle: gridSchema,
  solution: solutionSchema,
});

const leaderboardScoreSchema = z.object({
  difficulty: z.enum(["easy", "medium", "hard", "expert"]),
  elapsedSeconds: z.number().int().min(1).max(86_400),
  totalSeconds: z.number().int().min(1).max(172_800),
  pausedSeconds: z.number().int().min(0).max(86_400),
  pauseCount: z.number().int().min(0).max(10_000),
  resumeCount: z.number().int().min(0).max(10_000),
  mistakes: z.number().int().min(0).max(10_000),
  hintsUsed: z.number().int().min(0).max(1_000),
  puzzleTitle: z.string().trim().min(1).max(60).default("Sudoku puzzle"),
  sourceType: z.enum(["standard", "daily", "community"]).default("standard"),
  sourcePuzzleId: z.number().int().positive().nullable().optional(),
});

const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must contain at least 2 characters.").max(32),
  email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()),
  password: z.string().min(8, "Password must contain at least 8 characters.").max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});

type AuthUser = { id: string; name: string; email: string };
type EmailIdentity = { id: string | number; name: string; email: string };
const SESSION_COOKIE = "sudoku_session";
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const APP_URL = (process.env.APP_URL ?? "http://localhost:5173").replace(/\/$/, "");
const EMAIL_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function puzzleFingerprint(grid: number[][]): string {
  const canonical = grid.map((row) => row.map((value) => Number(value) || 0).join("")).join("");
  return createHash("sha256").update(canonical).digest("hex");
}

function derivePuzzleCategory(grid: number[][]): string {
  const clues = grid.flat().filter((value) => Number(value) > 0).length;
  if (clues >= 40) return "Warm-up";
  if (clues >= 34) return "Beginner";
  if (clues >= 29) return "Classic";
  if (clues >= 25) return "Advanced";
  return "Expert challenge";
}


async function sendResendEmail(input: { to: string; subject: string; html: string; text: string; idempotencyKey: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) throw new Error("RESEND_NOT_CONFIGURED");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`RESEND_REQUEST_FAILED_${response.status}: ${detail.slice(0, 500)}`);
  }
}

function actionEmailHtml(title: string, greeting: string, description: string, actionUrl: string, buttonLabel: string, expiry: string): string {
  return `<!doctype html><html><body style="margin:0;padding:32px 12px;background:#f7f4ed;font-family:Arial,sans-serif;color:#292820">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fffefa;border:1px solid #e5e0d5;border-radius:10px">
        <tr><td style="padding:32px">
          <p style="margin:0 0 20px;color:#a75d2d;font-size:12px;font-weight:bold;letter-spacing:2px">SUDOKU STUDIO</p>
          <h1 style="margin:0 0 12px;font-family:Georgia,serif;font-size:28px;font-weight:normal">${title}</h1>
          <p style="font-size:15px;line-height:1.6">${greeting}</p>
          <p style="font-size:14px;line-height:1.7;color:#696357">${description}</p>
          <p style="margin:26px 0"><a href="${actionUrl}" style="display:inline-block;padding:13px 19px;border-radius:5px;background:#292820;color:#fffefa;text-decoration:none;font-size:14px">${buttonLabel}</a></p>
          <p style="font-size:12px;line-height:1.6;color:#898579">This link expires in ${expiry}. If you did not request this, you can safely ignore this email.</p>
          <p style="margin-top:24px;padding-top:18px;border-top:1px solid #e5e0d5;font-size:11px;line-height:1.6;color:#9a9488">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${actionUrl}</span></p>
        </td></tr>
      </table>
    </td></tr></table>
  </body></html>`;
}

async function issueEmailVerification(user: EmailIdentity, enforceCooldown: boolean): Promise<boolean> {
  if (enforceCooldown) {
    const claimed = await pool!.query(
      `UPDATE auth_users SET email_verification_sent_at = NOW()
       WHERE id = $1 AND email_verified_at IS NULL
         AND (email_verification_sent_at IS NULL OR email_verification_sent_at < NOW() - INTERVAL '1 minute')
       RETURNING id`,
      [user.id],
    );
    if (!claimed.rowCount) return false;
  }

  const token = randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(token);
  await pool!.query("DELETE FROM auth_verification_tokens WHERE user_id = $1", [user.id]);
  await pool!.query(
    `INSERT INTO auth_verification_tokens (token_hash, user_id, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
    [tokenHash, user.id],
  );

  const link = `${APP_URL}/?verifyToken=${token}`;
  try {
    await sendResendEmail({
      to: user.email,
      subject: "Verify your Sudoku Studio email",
      html: actionEmailHtml(
        "Verify your email.",
        `Hello ${escapeHtml(user.name)},`,
        "Confirm your email address to finish creating your Sudoku Studio account.",
        link,
        "Verify email address",
        "24 hours",
      ),
      text: `Hello ${user.name}, verify your Sudoku Studio email by opening: ${link} This link expires in 24 hours.`,
      idempotencyKey: `verify-email-${tokenHash}`,
    });
    if (!enforceCooldown) {
      await pool!.query("UPDATE auth_users SET email_verification_sent_at = NOW() WHERE id = $1", [user.id]);
    }
    return true;
  } catch (error) {
    await pool!.query("DELETE FROM auth_verification_tokens WHERE token_hash = $1", [tokenHash]).catch(() => undefined);
    if (enforceCooldown) {
      await pool!.query("UPDATE auth_users SET email_verification_sent_at = NULL WHERE id = $1", [user.id]).catch(() => undefined);
    }
    throw error;
  }
}

async function issuePasswordReset(user: EmailIdentity): Promise<boolean> {
  const claimed = await pool!.query(
    `UPDATE auth_users SET password_reset_sent_at = NOW()
     WHERE id = $1 AND email_verified_at IS NOT NULL
       AND (password_reset_sent_at IS NULL OR password_reset_sent_at < NOW() - INTERVAL '1 minute')
     RETURNING id`,
    [user.id],
  );
  if (!claimed.rowCount) return false;

  const token = randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(token);
  await pool!.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [user.id]);
  await pool!.query(
    `INSERT INTO password_reset_tokens (token_hash, user_id, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
    [tokenHash, user.id],
  );

  const link = `${APP_URL}/?resetToken=${token}`;
  try {
    await sendResendEmail({
      to: user.email,
      subject: "Reset your Sudoku Studio password",
      html: actionEmailHtml(
        "Reset your password.",
        `Hello ${escapeHtml(user.name)},`,
        "We received a request to reset the password for your Sudoku Studio account.",
        link,
        "Choose a new password",
        "1 hour",
      ),
      text: `Hello ${user.name}, reset your Sudoku Studio password by opening: ${link} This link expires in 1 hour. If you did not request this, ignore this email.`,
      idempotencyKey: `password-reset-${tokenHash}`,
    });
    return true;
  } catch (error) {
    await pool!.query("DELETE FROM password_reset_tokens WHERE token_hash = $1", [tokenHash]).catch(() => undefined);
    await pool!.query("UPDATE auth_users SET password_reset_sent_at = NULL WHERE id = $1", [user.id]).catch(() => undefined);
    throw error;
  }
}

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key as Buffer);
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await derivePassword(password, salt);
  return ["scrypt", "16384", "8", "1", salt.toString("hex"), derived.toString("hex")].join("$");
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, n, r, p, saltHex, keyHex] = encoded.split("$");
  if (algorithm !== "scrypt" || n !== "16384" || r !== "8" || p !== "1" || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  if (expected.length !== 64) return false;
  const actual = await derivePassword(password, Buffer.from(saltHex, "hex"));
  return timingSafeEqual(expected, actual);
}

function readSessionToken(req: express.Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    const token = part.slice(separator + 1).trim();
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  return null;
}

function sessionCookieOptions() {
  const sameSite = process.env.COOKIE_SAME_SITE === "none" ? "none" : "lax";
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
  } as const;
}

function setSessionCookie(res: express.Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    ...sessionCookieOptions(),
    maxAge: SESSION_DURATION_MS,
  });
}

function clearSessionCookie(res: express.Response): void {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
}

async function getAuthenticatedUser(req: express.Request): Promise<AuthUser | null> {
  const token = readSessionToken(req);
  if (!token || !pool) return null;
  const result = await pool.query(
    `SELECT users.id, users.name, users.email
     FROM auth_sessions AS sessions
     INNER JOIN auth_users AS users ON users.id = sessions.user_id
     WHERE sessions.token_hash = $1 AND sessions.expires_at > NOW()
       AND users.email_verified_at IS NOT NULL`,
    [hashSessionToken(token)],
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0] as { id: string | number; name: string; email: string };
  return { id: String(row.id), name: row.name, email: row.email };
}

async function requireAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): Promise<void> {
  if (!databaseRequired(res)) return;
  try {
    await ensureSchema();
    const user = await getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: "Please sign in to continue." });
      return;
    }
    res.locals.authUser = user;
    next();
  } catch (error) {
    console.error("Authentication check failed:", error);
    res.status(500).json({ error: "Could not verify your account session." });
  }
}

async function createUserSession(userId: string, res: express.Response): Promise<void> {
  const token = randomBytes(32).toString("hex");
  await pool!.query(
    `INSERT INTO auth_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
    [hashSessionToken(token), userId],
  );
  setSessionCookie(res, token);
}

let schemaPromise: Promise<void> | null = null;

async function ensureSchema(): Promise<void> {
  if (!pool) throw new Error("DATABASE_NOT_CONFIGURED");
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await pool!.query(`
        CREATE TABLE IF NOT EXISTS auth_users (
          id BIGSERIAL PRIMARY KEY,
          name VARCHAR(32) NOT NULL,
          email VARCHAR(255) NOT NULL,
          password_hash TEXT NOT NULL,
          email_verified_at TIMESTAMPTZ,
          email_verification_sent_at TIMESTAMPTZ,
          password_reset_sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
        ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS email_verification_sent_at TIMESTAMPTZ;
        ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS password_reset_sent_at TIMESTAMPTZ;
        CREATE UNIQUE INDEX IF NOT EXISTS auth_users_email_unique_idx ON auth_users (LOWER(email));

        CREATE TABLE IF NOT EXISTS auth_verification_tokens (
          token_hash CHAR(64) PRIMARY KEY,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS auth_verification_tokens_user_idx ON auth_verification_tokens(user_id);

        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          token_hash CHAR(64) PRIMARY KEY,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx ON password_reset_tokens(user_id);

        CREATE TABLE IF NOT EXISTS auth_sessions (
          token_hash CHAR(64) PRIMARY KEY,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);

        CREATE TABLE IF NOT EXISTS community_puzzles (
          id BIGSERIAL PRIMARY KEY,
          title VARCHAR(60) NOT NULL,
          author VARCHAR(32) NOT NULL DEFAULT 'Guest',
          difficulty VARCHAR(10) NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard', 'expert')),
          category VARCHAR(30) NOT NULL DEFAULT 'Classic',
          note VARCHAR(500) NOT NULL DEFAULT '',
          puzzle JSONB NOT NULL,
          solution JSONB NOT NULL,
          puzzle_hash CHAR(64),
          plays INTEGER NOT NULL DEFAULT 0 CHECK (plays >= 0),
          solves INTEGER NOT NULL DEFAULT 0 CHECK (solves >= 0),
          likes INTEGER NOT NULL DEFAULT 0 CHECK (likes >= 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          owner_id BIGINT REFERENCES auth_users(id) ON DELETE SET NULL
        );
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES auth_users(id) ON DELETE SET NULL;
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS category VARCHAR(30) NOT NULL DEFAULT 'Classic';
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS note VARCHAR(500) NOT NULL DEFAULT '';
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS puzzle_hash CHAR(64);
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS solves INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE community_puzzles ADD COLUMN IF NOT EXISTS likes INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS community_puzzles_created_at_idx ON community_puzzles(created_at DESC);
        CREATE INDEX IF NOT EXISTS community_puzzles_owner_idx ON community_puzzles(owner_id);

        CREATE TABLE IF NOT EXISTS leaderboard_scores (
          id BIGSERIAL PRIMARY KEY,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          difficulty VARCHAR(10) NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard', 'expert')),
          elapsed_seconds INTEGER NOT NULL CHECK (elapsed_seconds > 0 AND elapsed_seconds <= 86400),
          total_seconds INTEGER NOT NULL DEFAULT 0 CHECK (total_seconds >= 0),
          paused_seconds INTEGER NOT NULL DEFAULT 0 CHECK (paused_seconds >= 0),
          pause_count INTEGER NOT NULL DEFAULT 0 CHECK (pause_count >= 0),
          resume_count INTEGER NOT NULL DEFAULT 0 CHECK (resume_count >= 0),
          mistakes INTEGER NOT NULL DEFAULT 0 CHECK (mistakes >= 0),
          hints_used INTEGER NOT NULL DEFAULT 0 CHECK (hints_used >= 0),
          puzzle_title VARCHAR(60) NOT NULL DEFAULT 'Sudoku puzzle',
          source_type VARCHAR(12) NOT NULL DEFAULT 'standard',
          source_puzzle_id BIGINT REFERENCES community_puzzles(id) ON DELETE SET NULL,
          completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS total_seconds INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS paused_seconds INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS pause_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS resume_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS hints_used INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS source_type VARCHAR(12) NOT NULL DEFAULT 'standard';
        ALTER TABLE leaderboard_scores ADD COLUMN IF NOT EXISTS source_puzzle_id BIGINT REFERENCES community_puzzles(id) ON DELETE SET NULL;
        UPDATE leaderboard_scores SET total_seconds = elapsed_seconds WHERE total_seconds = 0;
        CREATE INDEX IF NOT EXISTS leaderboard_scores_user_level_idx ON leaderboard_scores(user_id, difficulty, elapsed_seconds, mistakes);
        CREATE INDEX IF NOT EXISTS leaderboard_scores_completed_at_idx ON leaderboard_scores(completed_at DESC);
      `);

      // Backfill fingerprints and automatic categories for puzzles that predate this migration.
      const legacyPuzzles = await pool!.query(
        "SELECT id, puzzle FROM community_puzzles WHERE puzzle_hash IS NULL OR category = 'Classic'",
      );
      for (const row of legacyPuzzles.rows as Array<{ id: string | number; puzzle: number[][] }>) {
        await pool!.query(
          "UPDATE community_puzzles SET puzzle_hash = COALESCE(puzzle_hash, $2), category = $3 WHERE id = $1",
          [row.id, puzzleFingerprint(row.puzzle), derivePuzzleCategory(row.puzzle)],
        );
      }

      // Keep the oldest copy and combine its public counters before deleting older duplicates.
      await pool!.query(`
        WITH duplicate_totals AS (
          SELECT puzzle_hash, MIN(id) AS keeper_id,
                 SUM(plays)::integer AS total_plays,
                 SUM(solves)::integer AS total_solves,
                 SUM(likes)::integer AS total_likes
          FROM community_puzzles
          WHERE puzzle_hash IS NOT NULL
          GROUP BY puzzle_hash
          HAVING COUNT(*) > 1
        )
        UPDATE community_puzzles AS keeper
        SET plays = duplicate_totals.total_plays,
            solves = duplicate_totals.total_solves,
            likes = duplicate_totals.total_likes
        FROM duplicate_totals
        WHERE keeper.id = duplicate_totals.keeper_id
      `);
      await pool!.query(`
        DELETE FROM community_puzzles AS duplicate
        USING community_puzzles AS keeper
        WHERE duplicate.puzzle_hash = keeper.puzzle_hash
          AND duplicate.id > keeper.id
      `);
      await pool!.query("CREATE UNIQUE INDEX IF NOT EXISTS community_puzzles_puzzle_hash_unique_idx ON community_puzzles(puzzle_hash)");
      await pool!.query("ALTER TABLE community_puzzles ALTER COLUMN puzzle_hash SET NOT NULL");

      await pool!.query(`
        CREATE TABLE IF NOT EXISTS community_puzzle_likes (
          puzzle_id BIGINT NOT NULL REFERENCES community_puzzles(id) ON DELETE CASCADE,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (puzzle_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS community_puzzle_solves (
          puzzle_id BIGINT NOT NULL REFERENCES community_puzzles(id) ON DELETE CASCADE,
          user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
          solved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (puzzle_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS community_puzzle_likes_user_idx ON community_puzzle_likes(user_id);
        CREATE INDEX IF NOT EXISTS community_puzzle_solves_user_idx ON community_puzzle_solves(user_id);
      `);
    })().catch((error: unknown) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

function isSolvedGrid(grid: number[][]): boolean {
  if (grid.length !== 9 || grid.some((row) => row.length !== 9)) return false;
  const validGroup = (values: number[]) => new Set(values).size === 9 && values.every((n) => n >= 1 && n <= 9);
  for (let index = 0; index < 9; index++) {
    if (!validGroup(grid[index]!)) return false;
    if (!validGroup(grid.map((row) => row[index]!))) return false;
  }
  for (let boxRow = 0; boxRow < 3; boxRow++) {
    for (let boxCol = 0; boxCol < 3; boxCol++) {
      const values: number[] = [];
      for (let row = boxRow * 3; row < boxRow * 3 + 3; row++) {
        for (let col = boxCol * 3; col < boxCol * 3 + 3; col++) values.push(grid[row]![col]!);
      }
      if (!validGroup(values)) return false;
    }
  }
  return true;
}

function countSolutions(input: number[][], limit = 2): number {
  const grid = input.map((row) => [...row]);
  let count = 0;

  function isSafe(row: number, col: number, value: number): boolean {
    for (let index = 0; index < 9; index++) {
      if (grid[row]![index] === value || grid[index]![col] === value) return false;
    }
    const boxRow = Math.floor(row / 3) * 3;
    const boxCol = Math.floor(col / 3) * 3;
    for (let r = boxRow; r < boxRow + 3; r++) {
      for (let c = boxCol; c < boxCol + 3; c++) {
        if (grid[r]![c] === value) return false;
      }
    }
    return true;
  }

  function solve(): void {
    if (count >= limit) return;
    let best: { row: number; col: number; candidates: number[] } | null = null;
    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 9; col++) {
        if (grid[row]![col] !== 0) continue;
        const candidates = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => isSafe(row, col, n));
        if (candidates.length === 0) return;
        if (!best || candidates.length < best.candidates.length) best = { row, col, candidates };
        if (best.candidates.length === 1) break;
      }
      if (best?.candidates.length === 1) break;
    }
    if (!best) {
      count++;
      return;
    }
    for (const value of best.candidates) {
      grid[best.row]![best.col] = value;
      solve();
      grid[best.row]![best.col] = 0;
      if (count >= limit) return;
    }
  }

  solve();
  return count;
}

function databaseRequired(res: express.Response): boolean {
  if (pool) return true;
  res.status(503).json({
    error: "Neon database is not configured.",
    detail: "Add DATABASE_URL to apps/api/.env, then restart the API.",
  });
  return false;
}

app.get("/api/health", async (_req, res) => {
  let database: "not_configured" | "connected" | "unavailable" = "not_configured";
  if (pool) {
    try {
      await pool.query("SELECT 1");
      database = "connected";
    } catch {
      database = "unavailable";
    }
  }
  res.json({
    status: "ok",
    app: "sudoku-studio-api",
    database,
    timestamp: new Date().toISOString(),
  });
});

app.get("/api", (_req, res) => {
  res.json({ name: "SUDOKU STUDIO API", version: "0.2.0", phase: 2 });
});

app.get("/api/auth/me", async (req, res) => {
  if (!databaseRequired(res)) return;
  try {
    await ensureSchema();
    const user = await getAuthenticatedUser(req);
    res.json({ user });
  } catch (error) {
    console.error("Could not read account session:", error);
    res.status(500).json({ error: "Could not load your account." });
  }
});

app.post("/api/auth/verify-email", async (req, res) => {
  if (!databaseRequired(res)) return;
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  if (!EMAIL_TOKEN_PATTERN.test(token)) return res.status(400).json({ error: "This verification link is invalid or incomplete." });

  try {
    await ensureSchema();
    const result = await pool!.query(
      `WITH consumed AS (
         DELETE FROM auth_verification_tokens
         WHERE token_hash = $1 AND expires_at > NOW()
         RETURNING user_id
       )
       UPDATE auth_users
       SET email_verified_at = COALESCE(email_verified_at, NOW()),
           email_verification_sent_at = NULL
       FROM consumed
       WHERE auth_users.id = consumed.user_id
       RETURNING auth_users.id`,
      [hashSessionToken(token)],
    );
    if (!result.rowCount) return res.status(400).json({ error: "This verification link has expired or has already been used. Request a new one." });
    res.json({ ok: true, message: "Email verified. You can now sign in." });
  } catch (error) {
    console.error("Email verification failed:", error);
    res.status(500).json({ error: "Could not verify this email address. Please try again." });
  }
});

app.post("/api/auth/verification/resend", async (req, res) => {
  if (!databaseRequired(res)) return;
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) {
    return res.status(503).json({ error: "Email delivery is not configured yet." });
  }
  const parsed = z.object({ email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });

  try {
    await ensureSchema();
    const result = await pool!.query(
      "SELECT id, name, email, email_verified_at FROM auth_users WHERE LOWER(email) = $1 LIMIT 1",
      [parsed.data.email],
    );
    const user = result.rows[0] as (EmailIdentity & { email_verified_at: Date | null }) | undefined;
    if (user && !user.email_verified_at) {
      await issueEmailVerification(user, true);
    }
    res.json({ message: "If this account needs verification, a new link will be sent when the request is allowed." });
  } catch (error) {
    console.error("Could not resend verification email:", error);
    res.status(502).json({ error: "Could not send the verification email. Check the Resend configuration." });
  }
});

app.post("/api/auth/password/forgot", async (req, res) => {
  if (!databaseRequired(res)) return;
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) {
    return res.status(503).json({ error: "Email delivery is not configured yet." });
  }
  const parsed = z.object({ email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Enter a valid email address." });

  try {
    await ensureSchema();
    const result = await pool!.query(
      "SELECT id, name, email FROM auth_users WHERE LOWER(email) = $1 AND email_verified_at IS NOT NULL LIMIT 1",
      [parsed.data.email],
    );
    const user = result.rows[0] as EmailIdentity | undefined;
    if (user) await issuePasswordReset(user);
    res.json({ message: "If a verified account exists for that email, a password reset link will be sent." });
  } catch (error) {
    console.error("Could not send password reset email:", error);
    res.status(502).json({ error: "Could not send the reset email. Please try again later." });
  }
});

app.post("/api/auth/password/reset", async (req, res) => {
  if (!databaseRequired(res)) return;
  const parsed = z.object({
    token: z.string().regex(EMAIL_TOKEN_PATTERN),
    password: z.string().min(8).max(128),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "The reset link or new password is invalid." });

  try {
    await ensureSchema();
    const passwordHash = await hashPassword(parsed.data.password);
    const result = await pool!.query(
      `WITH consumed AS (
         DELETE FROM password_reset_tokens
         WHERE token_hash = $1 AND expires_at > NOW()
         RETURNING user_id
       )
       UPDATE auth_users
       SET password_hash = $2, password_reset_sent_at = NULL
       FROM consumed
       WHERE auth_users.id = consumed.user_id
       RETURNING auth_users.id`,
      [hashSessionToken(parsed.data.token), passwordHash],
    );
    if (!result.rowCount) return res.status(400).json({ error: "This reset link has expired or has already been used. Request another one." });
    await pool!.query("DELETE FROM auth_sessions WHERE user_id = $1", [result.rows[0]!.id]);
    res.json({ ok: true, message: "Password updated. Sign in with your new password." });
  } catch (error) {
    console.error("Password reset failed:", error);
    res.status(500).json({ error: "Could not reset your password. Please try again." });
  }
});

app.post("/api/auth/register", async (req, res) => {
  if (!databaseRequired(res)) return;
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) {
    return res.status(503).json({ error: "Email delivery is not configured. Add RESEND_API_KEY and RESEND_FROM_EMAIL to apps/api/.env." });
  }
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Check your registration details." });
  }

  try {
    await ensureSchema();
    const passwordHash = await hashPassword(parsed.data.password);
    const result = await pool!.query(
      `INSERT INTO auth_users (name, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, name, email`,
      [parsed.data.name, parsed.data.email, passwordHash],
    );
    const user = result.rows[0] as EmailIdentity;
    try {
      await issueEmailVerification(user, false);
      res.status(201).json({
        emailSent: true,
        message: "Account created. Check your inbox for the verification link.",
      });
    } catch (emailError) {
      console.error("Verification email could not be sent:", emailError);
      res.status(201).json({
        emailSent: false,
        message: "Account created, but the verification email could not be sent. Check the email settings or try resending.",
      });
    }
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "An account with this email already exists. Sign in or resend its verification email." });
    }
    console.error("Account registration failed:", error);
    res.status(500).json({ error: "Could not create your account. Please try again." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  if (!databaseRequired(res)) return;
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Enter a valid email address and password." });
  }

  try {
    await ensureSchema();
    const result = await pool!.query(
      "SELECT id, name, email, password_hash, email_verified_at FROM auth_users WHERE LOWER(email) = $1 LIMIT 1",
      [parsed.data.email],
    );
    const row = result.rows[0] as { id: string | number; name: string; email: string; password_hash: string; email_verified_at: Date | null } | undefined;
    if (!row || !(await verifyPassword(parsed.data.password, row.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }
    if (!row.email_verified_at) {
      return res.status(403).json({
        code: "EMAIL_NOT_VERIFIED",
        error: "Please verify your email address before signing in.",
      });
    }

    await createUserSession(String(row.id), res);
    res.json({ user: { id: String(row.id), name: row.name, email: row.email } });
  } catch (error) {
    console.error("Account login failed:", error);
    res.status(500).json({ error: "Could not sign in. Please try again." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  const token = readSessionToken(req);
  try {
    if (token && pool) {
      await ensureSchema();
      await pool.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hashSessionToken(token)]);
    }
  } catch (error) {
    console.error("Account logout failed:", error);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/community/puzzles/:id", async (req, res) => {
  if (!databaseRequired(res)) return;
  const puzzleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!puzzleId || !/^\\d+$/.test(puzzleId)) {
    return res.status(400).json({ error: "Invalid puzzle id." });
  }
  try {
    await ensureSchema();
    const user = await getAuthenticatedUser(req).catch(() => null);
    const result = await pool!.query(
      `SELECT
         puzzles.id, puzzles.title, puzzles.author, puzzles.difficulty, puzzles.category,
         puzzles.note, puzzles.puzzle, puzzles.solution, puzzles.plays, puzzles.solves,
         puzzles.likes, puzzles.created_at,
         EXISTS (
           SELECT 1 FROM community_puzzle_likes AS my_like
           WHERE my_like.puzzle_id = puzzles.id AND my_like.user_id = $2
         ) AS liked_by_me
       FROM community_puzzles AS puzzles
       WHERE puzzles.id = $1
       LIMIT 1`,
      [puzzleId, user?.id ?? null],
    );
    if (!result.rowCount) return res.status(404).json({ error: "This shared puzzle could not be found." });
    res.json({ puzzle: result.rows[0] });
  } catch (error) {
    console.error("Community puzzle lookup failed:", error);
    res.status(500).json({ error: "Could not load this shared puzzle." });
  }
});

app.get("/api/community/puzzles", async (req, res) => {
  if (!databaseRequired(res)) return;
  try {
    await ensureSchema();
    const requestedLimit = Number(req.query.limit ?? 60);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100) : 60;
    const user = await getAuthenticatedUser(req).catch(() => null);
    const result = await pool!.query(
      `SELECT
         puzzles.id, puzzles.title, puzzles.author, puzzles.difficulty, puzzles.category,
         puzzles.note, puzzles.puzzle, puzzles.solution, puzzles.plays, puzzles.solves,
         puzzles.likes, puzzles.created_at,
         EXISTS (
           SELECT 1 FROM community_puzzle_likes AS my_like
           WHERE my_like.puzzle_id = puzzles.id AND my_like.user_id = $2
         ) AS liked_by_me
       FROM community_puzzles AS puzzles
       ORDER BY puzzles.created_at DESC
       LIMIT $1`,
      [limit, user?.id ?? null],
    );
    res.json({ puzzles: result.rows });
  } catch (error) {
    console.error("Community list failed:", error);
    res.status(500).json({ error: "Could not load community puzzles." });
  }
});

app.post("/api/community/puzzles", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const parsed = publishSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Check the puzzle details and try again.",
      issues: parsed.error.flatten(),
    });
  }

  const { title, note, difficulty, puzzle, solution } = parsed.data;
  const authUser = res.locals.authUser as AuthUser;
  if (!isSolvedGrid(solution)) {
    return res.status(400).json({ error: "The submitted solution is not a valid completed Sudoku grid." });
  }
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      const given = puzzle[row]![col]!;
      if (given !== 0 && given !== solution[row]![col]) {
        return res.status(400).json({ error: "The puzzle clues do not match the submitted solution." });
      }
    }
  }
  if (countSolutions(puzzle, 2) !== 1) {
    return res.status(400).json({ error: "The puzzle must have exactly one valid solution before it can be shared." });
  }

  const puzzleHash = puzzleFingerprint(puzzle);
  const category = derivePuzzleCategory(puzzle);
  try {
    await ensureSchema();
    const duplicate = await pool!.query(
      "SELECT id, title FROM community_puzzles WHERE puzzle_hash = $1 LIMIT 1",
      [puzzleHash],
    );
    if (duplicate.rowCount) {
      return res.status(409).json({
        code: "DUPLICATE_PUZZLE",
        error: `This exact puzzle is already in the library as “${duplicate.rows[0]!.title}”. Try sharing a different grid.`,
      });
    }

    const result = await pool!.query(
      `INSERT INTO community_puzzles
         (title, author, difficulty, category, note, puzzle, solution, puzzle_hash, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)
       RETURNING id, title, author, difficulty, category, note, puzzle, solution,
                 plays, solves, likes, created_at`,
      [title, authUser.name, difficulty, category, note, JSON.stringify(puzzle), JSON.stringify(solution), puzzleHash, authUser.id],
    );
    res.status(201).json({ puzzle: result.rows[0] });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ code: "DUPLICATE_PUZZLE", error: "This puzzle has already been shared. Duplicate grids are not added to the library." });
    }
    console.error("Publishing puzzle failed:", error);
    res.status(500).json({ error: "Could not publish the puzzle. Check your database connection." });
  }
});

app.post("/api/community/puzzles/:id/play", async (req, res) => {
  if (!databaseRequired(res)) return;
  const puzzleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!puzzleId || !/^\d+$/.test(puzzleId)) {
    return res.status(400).json({ error: "Invalid puzzle id." });
  }
  try {
    await ensureSchema();
    const result = await pool!.query(
      "UPDATE community_puzzles SET plays = plays + 1 WHERE id = $1 RETURNING plays",
      [puzzleId],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Puzzle not found." });
    res.json({ plays: result.rows[0]!.plays });
  } catch (error) {
    console.error("Puzzle play count failed:", error);
    res.status(500).json({ error: "Could not update the play count." });
  }
});

app.post("/api/community/puzzles/:id/like", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const puzzleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!puzzleId || !/^\d+$/.test(puzzleId)) return res.status(400).json({ error: "Invalid puzzle id." });
  const user = res.locals.authUser as AuthUser;
  const client = await pool!.connect();
  try {
    await client.query("BEGIN");
    const puzzleResult = await client.query(
      "SELECT id FROM community_puzzles WHERE id = $1 FOR UPDATE",
      [puzzleId],
    );
    if (!puzzleResult.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Puzzle not found." });
    }
    const existing = await client.query(
      "SELECT 1 FROM community_puzzle_likes WHERE puzzle_id = $1 AND user_id = $2",
      [puzzleId, user.id],
    );
    let liked: boolean;
    if (existing.rowCount) {
      await client.query("DELETE FROM community_puzzle_likes WHERE puzzle_id = $1 AND user_id = $2", [puzzleId, user.id]);
      await client.query("UPDATE community_puzzles SET likes = GREATEST(likes - 1, 0) WHERE id = $1", [puzzleId]);
      liked = false;
    } else {
      await client.query(
        "INSERT INTO community_puzzle_likes (puzzle_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [puzzleId, user.id],
      );
      await client.query("UPDATE community_puzzles SET likes = likes + 1 WHERE id = $1", [puzzleId]);
      liked = true;
    }
    const count = await client.query("SELECT likes FROM community_puzzles WHERE id = $1", [puzzleId]);
    await client.query("COMMIT");
    res.json({ liked, likes: count.rows[0]!.likes });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Puzzle like toggle failed:", error);
    res.status(500).json({ error: "Could not update your like. Please try again." });
  } finally {
    client.release();
  }
});

app.post("/api/community/puzzles/:id/solve", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const puzzleId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!puzzleId || !/^\d+$/.test(puzzleId)) return res.status(400).json({ error: "Invalid puzzle id." });
  const user = res.locals.authUser as AuthUser;
  const client = await pool!.connect();
  try {
    await client.query("BEGIN");
    const puzzle = await client.query("SELECT id FROM community_puzzles WHERE id = $1 FOR UPDATE", [puzzleId]);
    if (!puzzle.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Puzzle not found." });
    }
    const inserted = await client.query(
      `INSERT INTO community_puzzle_solves (puzzle_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING
       RETURNING puzzle_id`,
      [puzzleId, user.id],
    );
    if (inserted.rowCount) {
      await client.query("UPDATE community_puzzles SET solves = solves + 1 WHERE id = $1", [puzzleId]);
    }
    const result = await client.query("SELECT solves FROM community_puzzles WHERE id = $1", [puzzleId]);
    await client.query("COMMIT");
    res.json({ solved: Boolean(inserted.rowCount), solves: result.rows[0]!.solves });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Community solve count failed:", error);
    res.status(500).json({ error: "Could not record this solve." });
  } finally {
    client.release();
  }
});

app.get("/api/leaderboard", async (req, res) => {
  if (!databaseRequired(res)) return;
  const requestedDifficulty = req.query.difficulty;
  const difficulty = requestedDifficulty === undefined || requestedDifficulty === "all" ? null : requestedDifficulty;
  if (difficulty !== null && !["easy", "medium", "hard", "expert"].includes(String(difficulty))) {
    return res.status(400).json({ error: "Choose a valid difficulty filter." });
  }

  try {
    await ensureSchema();
    const result = await pool!.query(
      `WITH scored AS (
         SELECT
           scores.user_id,
           users.name,
           scores.difficulty,
           scores.elapsed_seconds,
           scores.total_seconds,
           scores.paused_seconds,
           scores.pause_count,
           scores.resume_count,
           scores.mistakes,
           scores.hints_used,
           scores.source_type,
           scores.completed_at,
           (
             scores.total_seconds
             + scores.pause_count * 15
             + scores.resume_count * 5
             + scores.mistakes * 45
             + scores.hints_used * 90
           )::numeric AS performance_score
         FROM leaderboard_scores AS scores
         INNER JOIN auth_users AS users ON users.id = scores.user_id
       ),
       personal_bests AS (
         SELECT *,
           ROW_NUMBER() OVER (
             PARTITION BY user_id, difficulty
             ORDER BY performance_score ASC, elapsed_seconds ASC, completed_at ASC
           ) AS personal_rank
         FROM scored
       )
       SELECT name, difficulty, elapsed_seconds, total_seconds, paused_seconds,
              pause_count, resume_count, mistakes, hints_used, source_type,
              performance_score, completed_at
       FROM personal_bests
       WHERE personal_rank = 1 AND ($1::text IS NULL OR difficulty = $1)
       ORDER BY performance_score ASC, elapsed_seconds ASC, mistakes ASC, hints_used ASC
       LIMIT 100`,
      [difficulty],
    );
    res.json({ scores: result.rows });
  } catch (error) {
    console.error("Leaderboard query failed:", error);
    res.status(500).json({ error: "Could not load the leaderboard." });
  }
});

app.post("/api/leaderboard/scores", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const parsed = leaderboardScoreSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "The puzzle result is invalid. Please finish the puzzle and try again." });
  }
  if (parsed.data.totalSeconds !== parsed.data.elapsedSeconds + parsed.data.pausedSeconds) {
    return res.status(400).json({ error: "Total time must equal active time plus paused time." });
  }

  const user = res.locals.authUser as AuthUser;
  try {
    const result = await pool!.query(
      `INSERT INTO leaderboard_scores
         (user_id, difficulty, elapsed_seconds, total_seconds, paused_seconds,
          pause_count, resume_count, mistakes, hints_used, puzzle_title,
          source_type, source_puzzle_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, difficulty, elapsed_seconds, total_seconds, paused_seconds,
                 pause_count, resume_count, mistakes, hints_used, puzzle_title,
                 source_type, source_puzzle_id, completed_at`,
      [
        user.id,
        parsed.data.difficulty,
        parsed.data.elapsedSeconds,
        parsed.data.totalSeconds,
        parsed.data.pausedSeconds,
        parsed.data.pauseCount,
        parsed.data.resumeCount,
        parsed.data.mistakes,
        parsed.data.hintsUsed,
        parsed.data.puzzleTitle,
        parsed.data.sourceType,
        parsed.data.sourcePuzzleId ?? null,
      ],
    );
    res.status(201).json({
      score: result.rows[0],
      message: "Your full result has been added to the leaderboard.",
    });
  } catch (error) {
    console.error("Leaderboard score save failed:", error);
    res.status(500).json({ error: "Could not save your result. Please try again." });
  }
});


app.listen(port, () => {
  console.log(`SUDOKU STUDIO API listening on http://localhost:${port}`);
  if (pool) {
    void ensureSchema()
      .then(() => console.log("Neon community schema is ready."))
      .catch((error: unknown) => console.error("Neon connection/schema setup failed:", error));
  } else {
    console.log("Neon is not configured yet. Add DATABASE_URL to apps/api/.env.");
  }
});
