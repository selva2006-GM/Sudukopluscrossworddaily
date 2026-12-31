import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dns from "node:dns";
import net from "node:net";
import cors from "cors";
import express from "express";
import { Pool, type PoolClient } from "pg";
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
const MATCH_TIME_LIMIT_SECONDS = 20 * 60;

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
  let stage = "ensure-auth-schema";
  try {
    await ensureSchema();
    stage = "read-auth-session";
    const user = await getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: "Please sign in to continue." });
      return;
    }
    res.locals.authUser = user;
    next();
  } catch (error) {
    console.error("Authentication check failed:", { stage, error });
    const dbError = error as { code?: string; detail?: string; hint?: string; position?: string };
    const diagnostics = process.env.NODE_ENV !== "production" ? {
      diagnostic: `${stage}: ${error instanceof Error ? error.message : "Unknown database error"}`,
      dbCode: dbError.code,
      dbDetail: dbError.detail,
      dbHint: dbError.hint,
      dbPosition: dbError.position,
    } : {};
    res.status(500).json({ error: "Could not verify your account session.", ...diagnostics });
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
  let stage = "ensure-auth-schema";
  try {
    await ensureSchema();
    stage = "read-auth-session";
    const user = await getAuthenticatedUser(req);
    res.json({ user });
  } catch (error) {
    console.error("Could not read account session:", { stage, error });
    const dbError = error as { code?: string; detail?: string; hint?: string; position?: string };
    const diagnostics = process.env.NODE_ENV !== "production" ? {
      diagnostic: `${stage}: ${error instanceof Error ? error.message : "Unknown database error"}`,
      dbCode: dbError.code,
      dbDetail: dbError.detail,
      dbHint: dbError.hint,
      dbPosition: dbError.position,
    } : {};
    res.status(500).json({ error: "Could not load your account.", ...diagnostics });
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
  if (!puzzleId || !/^\d+$/.test(puzzleId)) {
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



/* 1v1 Sudoku matchmaking, private finish visibility, match chat and Elo. */
const matchChatSchema = z.object({ message: z.string().trim().min(1).max(280) });
const matchFinishSchema = z.object({ grid: gridSchema, mistakes: z.number().int().min(0).max(10000).default(0) });
let matchSchemaPromise: Promise<void> | null = null;

async function ensureMatchSchema(): Promise<void> {
  if (!pool) throw new Error("DATABASE_NOT_CONFIGURED");
  if (!matchSchemaPromise) {
    matchSchemaPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS sudoku_match_ratings (
        user_id BIGINT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
        rating INTEGER NOT NULL DEFAULT 1200 CHECK (rating >= 100),
        wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
        losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
        draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sudoku_match_queue (
        user_id BIGINT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
        rating INTEGER NOT NULL DEFAULT 1200,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS sudoku_match_queue_joined_idx ON sudoku_match_queue(joined_at);
      CREATE TABLE IF NOT EXISTS sudoku_matches (
        id BIGSERIAL PRIMARY KEY,
        player_one_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        player_two_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        difficulty VARCHAR(10) NOT NULL DEFAULT 'medium',
        puzzle JSONB NOT NULL,
        winner_user_id BIGINT REFERENCES auth_users(id) ON DELETE SET NULL,
        state VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (state IN ('active','finished')),
        time_limit_seconds INTEGER NOT NULL DEFAULT 1200 CHECK (time_limit_seconds > 0),
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deadline_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '20 minutes'),
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (player_one_id <> player_two_id)
      );
      CREATE INDEX IF NOT EXISTS sudoku_matches_player_one_idx ON sudoku_matches(player_one_id, started_at DESC);
      ALTER TABLE sudoku_matches ADD COLUMN IF NOT EXISTS time_limit_seconds INTEGER NOT NULL DEFAULT 1200;
      ALTER TABLE sudoku_matches ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
      UPDATE sudoku_matches SET deadline_at = started_at + make_interval(secs => time_limit_seconds) WHERE deadline_at IS NULL;
      ALTER TABLE sudoku_matches ALTER COLUMN deadline_at SET DEFAULT (NOW() + INTERVAL '20 minutes');
      ALTER TABLE sudoku_matches ALTER COLUMN deadline_at SET NOT NULL;
      CREATE INDEX IF NOT EXISTS sudoku_matches_player_two_idx ON sudoku_matches(player_two_id, started_at DESC);
      CREATE TABLE IF NOT EXISTS sudoku_match_results (
        match_id BIGINT NOT NULL REFERENCES sudoku_matches(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        elapsed_seconds INTEGER NOT NULL CHECK (elapsed_seconds > 0),
        mistakes INTEGER NOT NULL DEFAULT 0 CHECK (mistakes >= 0),
        outcome VARCHAR(8) NOT NULL CHECK (outcome IN ('win','loss','draw')),
        rating_before INTEGER,
        rating_after INTEGER,
        rating_change INTEGER,
        finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (match_id,user_id)
      );
      ALTER TABLE sudoku_match_results DROP CONSTRAINT IF EXISTS sudoku_match_results_outcome_check;
      ALTER TABLE sudoku_match_results ADD CONSTRAINT sudoku_match_results_outcome_check CHECK (outcome IN ('win','loss','draw'));
      CREATE TABLE IF NOT EXISTS sudoku_match_messages (
        id BIGSERIAL PRIMARY KEY,
        match_id BIGINT NOT NULL REFERENCES sudoku_matches(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        body VARCHAR(280) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS sudoku_match_messages_match_idx ON sudoku_match_messages(match_id,id);
      INSERT INTO sudoku_match_ratings(user_id)
      SELECT id FROM auth_users ON CONFLICT (user_id) DO NOTHING;
    `).then(() => undefined).catch((error) => { matchSchemaPromise = null; throw error; });
  }
  await matchSchemaPromise;
}

function shuffledMatch<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function countMatchSolutions(input: number[][], limit = 2): number {
  const grid = input.map((row) => [...row]);
  let count = 0;
  const optionsAt = (row: number, col: number) => {
    const used = new Set<number>();
    for (let i = 0; i < 9; i++) {
      if (grid[row]![i]) used.add(grid[row]![i]!);
      if (grid[i]![col]) used.add(grid[i]![col]!);
    }
    const br = Math.floor(row / 3) * 3, bc = Math.floor(col / 3) * 3;
    for (let r = br; r < br + 3; r++) for (let c = bc; c < bc + 3; c++) if (grid[r]![c]) used.add(grid[r]![c]!);
    return [1,2,3,4,5,6,7,8,9].filter((value) => !used.has(value));
  };
  const solve = (): void => {
    if (count >= limit) return;
    let best: number[] | null = null, bestRow = -1, bestCol = -1;
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
      if (grid[r]![c] !== 0) continue;
      const options = optionsAt(r,c);
      if (!options.length) return;
      if (best === null || options.length < best.length) { best = options; bestRow = r; bestCol = c; }
      if (best.length === 1) break;
    }
    if (!best) { count++; return; }
    for (const value of best) {
      grid[bestRow]![bestCol] = value; solve(); grid[bestRow]![bestCol] = 0;
      if (count >= limit) return;
    }
  };
  solve();
  return count;
}

function generateMatchPuzzle(): number[][] {
  const bands = shuffledMatch([0,1,2]), stacks = shuffledMatch([0,1,2]);
  const rows = bands.flatMap((band) => shuffledMatch([0,1,2]).map((offset) => band * 3 + offset));
  const cols = stacks.flatMap((stack) => shuffledMatch([0,1,2]).map((offset) => stack * 3 + offset));
  const digits = shuffledMatch([1,2,3,4,5,6,7,8,9]);
  const solution = rows.map((row) => cols.map((col) => digits[(row * 3 + Math.floor(row / 3) + col) % 9]!));
  const puzzle = solution.map((row) => [...row]);
  let clues = 81;
  for (const index of shuffledMatch(Array.from({length:81},(_,i)=>i))) {
    if (clues <= 32) break;
    const row = Math.floor(index / 9), col = index % 9, old = puzzle[row]![col]!;
    puzzle[row]![col] = 0;
    if (countMatchSolutions(puzzle,2) === 1) clues--; else puzzle[row]![col] = old;
  }
  return puzzle;
}

function isValidMatchSolution(grid: number[][], puzzle: number[][]): boolean {
  const valid = new Set([1,2,3,4,5,6,7,8,9]);
  if (grid.length !== 9 || puzzle.length !== 9) return false;
  for (let r = 0; r < 9; r++) {
    if (grid[r]?.length !== 9 || puzzle[r]?.length !== 9 || new Set(grid[r]).size !== 9) return false;
    if (grid[r]!.some((v) => !valid.has(v))) return false;
    for (let c = 0; c < 9; c++) if (puzzle[r]![c] !== 0 && puzzle[r]![c] !== grid[r]![c]) return false;
  }
  for (let c = 0; c < 9; c++) if (new Set(grid.map((row) => row[c])).size !== 9) return false;
  for (let br = 0; br < 3; br++) for (let bc = 0; bc < 3; bc++) {
    const values: number[] = [];
    for (let r = br*3; r < br*3+3; r++) for (let c = bc*3; c < bc*3+3; c++) values.push(grid[r]![c]!);
    if (new Set(values).size !== 9) return false;
  }
  return true;
}

function matchEloDelta(rating: number, opponentRating: number, score: 1 | 0.5 | 0): number {
  const expected = 1 / (1 + Math.pow(10, (opponentRating - rating) / 400));
  return Math.round(32 * (score - expected));
}


async function settleMatchRatings(client: PoolClient, matchId: string, playerOneId: string, playerTwoId: string): Promise<void> {
  const results = await client.query(
    "SELECT user_id,outcome FROM sudoku_match_results WHERE match_id=$1",
    [matchId],
  );
  if (results.rowCount !== 2) return;

  await client.query(
    "INSERT INTO sudoku_match_ratings(user_id) VALUES ($1),($2) ON CONFLICT DO NOTHING",
    [playerOneId, playerTwoId],
  );
  const ratings = await client.query(
    "SELECT user_id,rating FROM sudoku_match_ratings WHERE user_id=ANY($1::bigint[]) ORDER BY user_id FOR UPDATE",
    [[playerOneId, playerTwoId]],
  );
  const one = ratings.rows.find((row) => String(row.user_id) === playerOneId)!;
  const two = ratings.rows.find((row) => String(row.user_id) === playerTwoId)!;
  const oneOutcome = results.rows.find((row) => String(row.user_id) === playerOneId)?.outcome;
  const twoOutcome = results.rows.find((row) => String(row.user_id) === playerTwoId)?.outcome;
  if (!oneOutcome || !twoOutcome) throw new Error("MATCH_RESULT_PAIR_INCOMPLETE");

  const scoreOne = oneOutcome === "win" ? 1 : oneOutcome === "draw" ? 0.5 : 0;
  const beforeOne = Number(one.rating);
  const beforeTwo = Number(two.rating);
  const proposedDelta = matchEloDelta(beforeOne, beforeTwo, scoreOne);
  const afterOne = Math.max(100, beforeOne + proposedDelta);
  const afterTwo = Math.max(100, beforeTwo - (afterOne - beforeOne));

  const updateRating = async (userId: string, after: number, outcome: string) => {
    const wins = outcome === "win" ? 1 : 0;
    const losses = outcome === "loss" ? 1 : 0;
    const draws = outcome === "draw" ? 1 : 0;
    await client.query(
      `UPDATE sudoku_match_ratings
       SET rating=$2,
           wins=wins+$3,
           losses=losses+$4,
           draws=draws+$5,
           updated_at=NOW()
       WHERE user_id=$1`,
      [userId, after, wins, losses, draws],
    );
  };
  await updateRating(playerOneId, afterOne, oneOutcome);
  await updateRating(playerTwoId, afterTwo, twoOutcome);

  await client.query(
    `UPDATE sudoku_match_results SET
      rating_before=CASE WHEN user_id=$1 THEN $3 ELSE $4 END,
      rating_after=CASE WHEN user_id=$1 THEN $5 ELSE $6 END,
      rating_change=CASE WHEN user_id=$1 THEN $5-$3 ELSE $6-$4 END
     WHERE match_id=$2`,
    [playerOneId, matchId, beforeOne, beforeTwo, afterOne, afterTwo],
  );
  await client.query(
    "UPDATE sudoku_matches SET state='finished',completed_at=NOW() WHERE id=$1",
    [matchId],
  );
}

async function resolveExpiredMatch(matchId: string): Promise<void> {
  const client = await pool!.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id,player_one_id,player_two_id,winner_user_id,started_at,
              time_limit_seconds,deadline_at,state
       FROM sudoku_matches WHERE id=$1 FOR UPDATE`,
      [matchId],
    );
    if (!found.rowCount) {
      await client.query("COMMIT");
      return;
    }
    const match = found.rows[0] as {
      id: string | number;
      player_one_id: string | number;
      player_two_id: string | number;
      winner_user_id: string | number | null;
      started_at: Date;
      time_limit_seconds: number;
      deadline_at: Date;
      state: string;
    };
    if (match.state !== "active") {
      await client.query("COMMIT");
      return;
    }
    const deadline = await client.query(
      "SELECT NOW() >= $1::timestamptz AS expired",
      [match.deadline_at],
    );
    if (!deadline.rows[0]?.expired) {
      await client.query("COMMIT");
      return;
    }

    const oneId = String(match.player_one_id);
    const twoId = String(match.player_two_id);
    const winnerId = match.winner_user_id === null ? null : String(match.winner_user_id);
    const seconds = Number(match.time_limit_seconds);
    if (winnerId === null) {
      await client.query(
        `INSERT INTO sudoku_match_results(match_id,user_id,elapsed_seconds,mistakes,outcome)
         VALUES ($1,$2,$4,0,'draw'),($1,$3,$4,0,'draw')
         ON CONFLICT (match_id,user_id) DO NOTHING`,
        [matchId, oneId, twoId, seconds],
      );
    } else {
      const loserId = winnerId === oneId ? twoId : oneId;
      await client.query(
        `INSERT INTO sudoku_match_results(match_id,user_id,elapsed_seconds,mistakes,outcome)
         VALUES ($1,$2,$3,0,'loss') ON CONFLICT (match_id,user_id) DO NOTHING`,
        [matchId, loserId, seconds],
      );
    }
    await settleMatchRatings(client, matchId, oneId, twoId);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

app.get("/api/matchmaking/profile", requireAuth, async (_req, res) => {
  if (!databaseRequired(res)) return;
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    await pool!.query("INSERT INTO sudoku_match_ratings(user_id) VALUES ($1) ON CONFLICT DO NOTHING", [user.id]);
    const [profile, leaders] = await Promise.all([
      pool!.query("SELECT rating,wins,losses,draws FROM sudoku_match_ratings WHERE user_id=$1", [user.id]),
      pool!.query(`SELECT users.name,ratings.rating,ratings.wins,ratings.losses,ratings.draws
        FROM sudoku_match_ratings ratings INNER JOIN auth_users users ON users.id=ratings.user_id
        ORDER BY ratings.rating DESC,ratings.wins DESC,users.name ASC LIMIT 20`),
    ]);
    res.json({ rating: profile.rows[0], leaderboard: leaders.rows });
  } catch (error) {
    console.error("Match rating lookup failed:", error);
    res.status(500).json({ error: "Could not load your Match Rating." });
  }
});

app.get("/api/matchmaking/status", requireAuth, async (_req, res) => {
  if (!databaseRequired(res)) return;
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    await pool!.query("DELETE FROM sudoku_match_queue WHERE joined_at < NOW() - INTERVAL '3 minutes'");
    await pool!.query("UPDATE sudoku_match_queue SET joined_at=NOW() WHERE user_id=$1", [user.id]);
    const match = await pool!.query(
      "SELECT id FROM sudoku_matches WHERE state='active' AND (player_one_id=$1 OR player_two_id=$1) ORDER BY started_at DESC LIMIT 1",
      [user.id],
    );
    if (match.rowCount) return res.json({ matched: true, matchId: String(match.rows[0]!.id) });
    const queue = await pool!.query("SELECT joined_at FROM sudoku_match_queue WHERE user_id=$1", [user.id]);
    res.json({ matched: false, waiting: Boolean(queue.rowCount), joinedAt: queue.rows[0]?.joined_at ?? null });
  } catch (error) {
    console.error("Matchmaking status failed:", error);
    res.status(500).json({ error: "Could not check matchmaking status." });
  }
});

app.post("/api/matchmaking/join", requireAuth, async (_req, res) => {
  if (!databaseRequired(res)) return;
  const user = res.locals.authUser as AuthUser;
  const client = await pool!.connect();
  try {
    await ensureMatchSchema();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [74190231]);
    const current = await client.query(
      "SELECT id FROM sudoku_matches WHERE state='active' AND (player_one_id=$1 OR player_two_id=$1) ORDER BY started_at DESC LIMIT 1",
      [user.id],
    );
    if (current.rowCount) {
      await client.query("COMMIT");
      return res.json({ matched: true, matchId: String(current.rows[0]!.id) });
    }
    await client.query("DELETE FROM sudoku_match_queue WHERE joined_at < NOW() - INTERVAL '3 minutes'");
    await client.query("INSERT INTO sudoku_match_ratings(user_id) VALUES ($1) ON CONFLICT DO NOTHING", [user.id]);
    const ownRating = await client.query("SELECT rating FROM sudoku_match_ratings WHERE user_id=$1", [user.id]);
    await client.query(
      "INSERT INTO sudoku_match_queue(user_id,rating) VALUES ($1,$2) ON CONFLICT(user_id) DO UPDATE SET rating=EXCLUDED.rating",
      [user.id, ownRating.rows[0]!.rating],
    );
    const opponent = await client.query(
      `SELECT user_id FROM sudoku_match_queue WHERE user_id<>$1
       ORDER BY ABS(rating-$2),joined_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [user.id, ownRating.rows[0]!.rating],
    );
    if (!opponent.rowCount) {
      await client.query("COMMIT");
      return res.json({ matched: false, waiting: true });
    }
    const opponentId = String(opponent.rows[0]!.user_id);
    const puzzle = generateMatchPuzzle();
    const created = await client.query(
      "INSERT INTO sudoku_matches(player_one_id,player_two_id,difficulty,puzzle,time_limit_seconds,deadline_at) VALUES ($1,$2,'medium',$3::jsonb,$4,NOW()+make_interval(secs => $4)) RETURNING id",
      [user.id, opponentId, JSON.stringify(puzzle), MATCH_TIME_LIMIT_SECONDS],
    );
    await client.query("DELETE FROM sudoku_match_queue WHERE user_id=ANY($1::bigint[])", [[user.id,opponentId]]);
    await client.query("COMMIT");
    res.json({ matched: true, matchId: String(created.rows[0]!.id) });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Matchmaking join failed:", error);
    res.status(500).json({ error: "Could not find an opponent. Please try again." });
  } finally { client.release(); }
});

app.post("/api/matchmaking/leave", requireAuth, async (_req, res) => {
  if (!databaseRequired(res)) return;
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    await pool!.query("DELETE FROM sudoku_match_queue WHERE user_id=$1", [user.id]);
    res.json({ ok: true });
  } catch (error) {
    console.error("Leaving matchmaking queue failed:", error);
    res.status(500).json({ error: "Could not leave the queue." });
  }
});

app.get("/api/matches/:id", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!matchId || !/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid match id." });
  const user = res.locals.authUser as AuthUser;
  let stage = "ensure-match-schema";
  try {
    await ensureMatchSchema();
    stage = "resolve-match-deadline";
    await resolveExpiredMatch(matchId);
    stage = "select-match-and-players";
    const found = await pool!.query(
      `SELECT m.id,m.player_one_id,m.player_two_id,m.puzzle,m.started_at,m.deadline_at,m.time_limit_seconds,m.state,m.winner_user_id,
        p1.name AS name_one,p2.name AS name_two,r1.rating AS rating_one,r2.rating AS rating_two
       FROM sudoku_matches m
       JOIN auth_users p1 ON p1.id=m.player_one_id JOIN auth_users p2 ON p2.id=m.player_two_id
       JOIN sudoku_match_ratings r1 ON r1.user_id=m.player_one_id
       JOIN sudoku_match_ratings r2 ON r2.user_id=m.player_two_id
       WHERE m.id=$1 AND (m.player_one_id=$2 OR m.player_two_id=$2) LIMIT 1`,
      [matchId,user.id],
    );
    if (!found.rowCount) return res.status(404).json({ error: "Match not found." });
    const row = found.rows[0] as any;
    const isOne = String(row.player_one_id) === user.id;
    stage = "select-player-results";
    const opponentId = String(isOne ? row.player_two_id : row.player_one_id);
    const mine = await pool!.query(
      "SELECT elapsed_seconds,mistakes,outcome,rating_before,rating_after,rating_change FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
      [matchId,user.id],
    );
    stage = "select-opponent-result";
    const theirs = await pool!.query(
      "SELECT elapsed_seconds,mistakes FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
      [matchId,opponentId],
    );
    stage = "build-match-response";
    const hasFinished = Boolean(mine.rowCount);
    const myResult = mine.rows[0] ?? null;
    const opponentResult = theirs.rows[0] ?? null;
    res.json({ match: {
      id: String(row.id), puzzle: row.puzzle, difficulty: "medium", startedAt: row.started_at,
      deadlineAt: row.deadline_at, timeLimitSeconds: Number(row.time_limit_seconds),
      me: { name: isOne ? row.name_one : row.name_two, rating: Number(isOne ? row.rating_one : row.rating_two) },
      opponent: {
        name: isOne ? row.name_two : row.name_one,
        rating: Number(isOne ? row.rating_two : row.rating_one),
        finished: hasFinished ? Boolean(opponentResult) : false,
        elapsedSeconds: hasFinished && opponentResult ? Number(opponentResult.elapsed_seconds) : null,
        mistakes: hasFinished && opponentResult ? Number(opponentResult.mistakes) : null,
      },
      result: myResult ? {
        outcome: myResult.outcome, elapsedSeconds: Number(myResult.elapsed_seconds), mistakes: Number(myResult.mistakes),
        ratingBefore: myResult.rating_before === null ? null : Number(myResult.rating_before),
        ratingAfter: myResult.rating_after === null ? null : Number(myResult.rating_after),
        ratingChange: myResult.rating_change === null ? null : Number(myResult.rating_change),
      } : null,
      bothFinished: hasFinished && Boolean(opponentResult),
    }});
  } catch (error) {
    console.error("Match lookup failed:", { stage, matchId, userId: user.id, error });
    const dbError = error as { code?: string; detail?: string; hint?: string; position?: string };
    const diagnostics = process.env.NODE_ENV !== "production" ? {
      diagnostic: `${stage}: ${error instanceof Error ? error.message : "Unknown database error"}`,
      dbCode: dbError.code,
      dbDetail: dbError.detail,
      dbHint: dbError.hint,
      dbPosition: dbError.position,
    } : {};
    res.status(500).json({ error: "Could not load this match.", ...diagnostics });
  }
});

app.post("/api/matches/:id/finish", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!matchId || !/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid match id." });
  const parsed = matchFinishSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Submit a completed Sudoku grid to finish the race." });
  const user = res.locals.authUser as AuthUser;
  const client = await pool!.connect();
  try {
    await ensureMatchSchema();
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id,player_one_id,player_two_id,puzzle,winner_user_id,started_at,deadline_at,state FROM sudoku_matches WHERE id=$1 FOR UPDATE",
      [matchId],
    );
    if (!found.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Match not found." }); }
    const match = found.rows[0] as any;
    const oneId = String(match.player_one_id), twoId = String(match.player_two_id);
    if (user.id !== oneId && user.id !== twoId) {
      await client.query("ROLLBACK"); return res.status(403).json({ error: "You are not part of this match." });
    }
    if (match.state === "finished") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "The match has already ended." });
    }
    const deadlineCheck = await client.query("SELECT NOW() >= $1::timestamptz AS expired", [match.deadline_at]);
    if (deadlineCheck.rows[0]?.expired) {
      await client.query("ROLLBACK");
      await resolveExpiredMatch(matchId);
      return res.status(409).json({ error: "The 20-minute match time limit has expired." });
    }
    if (!isValidMatchSolution(parsed.data.grid, match.puzzle)) {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "That grid is not a valid completed solution for this puzzle." });
    }
    const mine = await client.query(
      "SELECT outcome FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
      [matchId,user.id],
    );
    if (!mine.rowCount) {
      const first = match.winner_user_id === null;
      const elapsed = await client.query(
        "SELECT GREATEST(1,FLOOR(EXTRACT(EPOCH FROM (NOW()-$1::timestamptz)))::integer) AS seconds",
        [match.started_at],
      );
      await client.query(
        "INSERT INTO sudoku_match_results(match_id,user_id,elapsed_seconds,mistakes,outcome) VALUES ($1,$2,$3,$4,$5)",
        [matchId,user.id,elapsed.rows[0]!.seconds,parsed.data.mistakes,first ? "win" : "loss"],
      );
      if (first) await client.query("UPDATE sudoku_matches SET winner_user_id=$2 WHERE id=$1", [matchId,user.id]);
    }
    await settleMatchRatings(client,matchId,oneId,twoId);
    const ownResult = await client.query(
      "SELECT outcome,elapsed_seconds,mistakes,rating_before,rating_after,rating_change FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
      [matchId,user.id],
    );
    await client.query("COMMIT");
    const result = ownResult.rows[0];
    res.json({ result: {
      outcome: result.outcome, elapsedSeconds: Number(result.elapsed_seconds), mistakes: Number(result.mistakes),
      ratingBefore: result.rating_before === null ? null : Number(result.rating_before),
      ratingAfter: result.rating_after === null ? null : Number(result.rating_after),
      ratingChange: result.rating_change === null ? null : Number(result.rating_change),
    }, ratingPending: result.rating_change === null });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("Match finish failed:", error);
    res.status(500).json({ error: "Could not submit your match result." });
  } finally { client.release(); }
});

app.post("/api/matches/:id/resign", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!matchId || !/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid match id." });
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    await resolveExpiredMatch(matchId);
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT id,player_one_id,player_two_id,winner_user_id,started_at,deadline_at,state FROM sudoku_matches WHERE id=$1 FOR UPDATE",
        [matchId],
      );
      if (!found.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Match not found." }); }
      const match = found.rows[0] as any;
      const oneId = String(match.player_one_id), twoId = String(match.player_two_id);
      if (user.id !== oneId && user.id !== twoId) {
        await client.query("ROLLBACK"); return res.status(403).json({ error: "You are not part of this match." });
      }
      if (match.state === "finished") {
        await client.query("ROLLBACK"); return res.status(409).json({ error: "This match has already ended." });
      }
      const deadlineCheck = await client.query("SELECT NOW() >= $1::timestamptz AS expired", [match.deadline_at]);
      if (deadlineCheck.rows[0]?.expired) {
        await client.query("ROLLBACK");
        await resolveExpiredMatch(matchId);
        return res.status(409).json({ error: "The 20-minute match time limit has expired." });
      }
      const existing = await client.query(
        "SELECT outcome,elapsed_seconds,mistakes,rating_before,rating_after,rating_change FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
        [matchId,user.id],
      );
      if (existing.rowCount) {
        await client.query("ROLLBACK"); return res.status(409).json({ error: "Your result has already been submitted." });
      }
      const opponentId = user.id === oneId ? twoId : oneId;
      const elapsed = await client.query(
        "SELECT GREATEST(1,FLOOR(EXTRACT(EPOCH FROM (NOW()-$1::timestamptz)))::integer) AS seconds",
        [match.started_at],
      );
      await client.query(
        "INSERT INTO sudoku_match_results(match_id,user_id,elapsed_seconds,mistakes,outcome) VALUES ($1,$2,$3,0,'loss')",
        [matchId,user.id,elapsed.rows[0]!.seconds],
      );
      if (match.winner_user_id === null) {
        await client.query(
          "UPDATE sudoku_matches SET winner_user_id=$2 WHERE id=$1",
          [matchId,opponentId],
        );
        await client.query(
          "INSERT INTO sudoku_match_results(match_id,user_id,elapsed_seconds,mistakes,outcome) VALUES ($1,$2,$3,0,'win')",
          [matchId,opponentId,elapsed.rows[0]!.seconds],
        );
      } else {
        // The opponent had already completed first, so the win result is already stored.
      }
      await settleMatchRatings(client,matchId,oneId,twoId);
      const mine = await client.query(
        "SELECT outcome,elapsed_seconds,mistakes,rating_before,rating_after,rating_change FROM sudoku_match_results WHERE match_id=$1 AND user_id=$2",
        [matchId,user.id],
      );
      await client.query("COMMIT");
      const result = mine.rows[0];
      res.json({ result: {
        outcome: result.outcome, elapsedSeconds: Number(result.elapsed_seconds), mistakes: Number(result.mistakes),
        ratingBefore: result.rating_before === null ? null : Number(result.rating_before),
        ratingAfter: result.rating_after === null ? null : Number(result.rating_after),
        ratingChange: result.rating_change === null ? null : Number(result.rating_change),
      } });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  } catch (error) {
    console.error("Match resignation failed:", error);
    res.status(500).json({ error: "Could not resign from this match." });
  }
});

app.get("/api/matches/:id/chat", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!matchId || !/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid match id." });
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    const member = await pool!.query("SELECT id FROM sudoku_matches WHERE id=$1 AND (player_one_id=$2 OR player_two_id=$2)", [matchId,user.id]);
    if (!member.rowCount) return res.status(404).json({ error: "Match chat not found." });
    const messages = await pool!.query(
      `SELECT messages.id,messages.user_id,users.name AS author,messages.body,messages.created_at
       FROM (SELECT id,user_id,body,created_at FROM sudoku_match_messages WHERE match_id=$1 ORDER BY id DESC LIMIT 80) messages
       JOIN auth_users users ON users.id=messages.user_id ORDER BY messages.id ASC`,
      [matchId],
    );
    res.json({ messages: messages.rows });
  } catch (error) {
    console.error("Match chat lookup failed:", error);
    res.status(500).json({ error: "Could not load the match chat." });
  }
});

app.post("/api/matches/:id/chat", requireAuth, async (req, res) => {
  if (!databaseRequired(res)) return;
  const matchId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!matchId || !/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid match id." });
  const parsed = matchChatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Messages must contain 1 to 280 characters." });
  const user = res.locals.authUser as AuthUser;
  try {
    await ensureMatchSchema();
    const member = await pool!.query("SELECT id FROM sudoku_matches WHERE id=$1 AND (player_one_id=$2 OR player_two_id=$2)", [matchId,user.id]);
    if (!member.rowCount) return res.status(404).json({ error: "Match chat not found." });
    const inserted = await pool!.query(
      "INSERT INTO sudoku_match_messages(match_id,user_id,body) VALUES ($1,$2,$3) RETURNING id,user_id,body,created_at",
      [matchId,user.id,parsed.data.message],
    );
    res.status(201).json({ message: { ...inserted.rows[0], author:user.name } });
  } catch (error) {
    console.error("Sending match chat failed:", error);
    res.status(500).json({ error: "Could not send your message." });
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
