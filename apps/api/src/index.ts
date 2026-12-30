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
  difficulty: z.enum(["easy", "medium", "hard", "expert"]),
  puzzle: gridSchema,
  solution: solutionSchema,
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
const SESSION_COOKIE = "sudoku_session";
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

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

function setSessionCookie(res: express.Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DURATION_MS,
  });
}

function clearSessionCookie(res: express.Response): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  });
}

async function getAuthenticatedUser(req: express.Request): Promise<AuthUser | null> {
  const token = readSessionToken(req);
  if (!token || !pool) return null;
  const result = await pool.query(
    `SELECT users.id, users.name, users.email
     FROM auth_sessions AS sessions
     INNER JOIN auth_users AS users ON users.id = sessions.user_id
     WHERE sessions.token_hash = $1 AND sessions.expires_at > NOW()`,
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
    schemaPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id BIGSERIAL PRIMARY KEY,
        name VARCHAR(32) NOT NULL,
        email VARCHAR(255) NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS auth_users_email_unique_idx
        ON auth_users (LOWER(email));

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash CHAR(64) PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx
        ON auth_sessions (expires_at);

      CREATE TABLE IF NOT EXISTS community_puzzles (
        id BIGSERIAL PRIMARY KEY,
        title VARCHAR(60) NOT NULL,
        author VARCHAR(32) NOT NULL DEFAULT 'Guest',
        difficulty VARCHAR(10) NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard', 'expert')),
        puzzle JSONB NOT NULL,
        solution JSONB NOT NULL,
        plays INTEGER NOT NULL DEFAULT 0 CHECK (plays >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        owner_id BIGINT REFERENCES auth_users(id) ON DELETE SET NULL
      );
      ALTER TABLE community_puzzles
        ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES auth_users(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS community_puzzles_created_at_idx
        ON community_puzzles (created_at DESC);
      CREATE INDEX IF NOT EXISTS community_puzzles_owner_idx
        ON community_puzzles (owner_id);
    `).then(() => undefined).catch((error: unknown) => {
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

app.post("/api/auth/register", async (req, res) => {
  if (!databaseRequired(res)) return;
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
    const user = result.rows[0] as { id: string | number; name: string; email: string };
    await createUserSession(String(user.id), res);
    await pool!.query("DELETE FROM auth_sessions WHERE expires_at < NOW()");
    res.status(201).json({ user: { id: String(user.id), name: user.name, email: user.email } });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "An account with this email already exists. Please sign in instead." });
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
      "SELECT id, name, email, password_hash FROM auth_users WHERE LOWER(email) = $1 LIMIT 1",
      [parsed.data.email],
    );
    const row = result.rows[0] as { id: string | number; name: string; email: string; password_hash: string } | undefined;
    if (!row || !(await verifyPassword(parsed.data.password, row.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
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

app.get("/api/community/puzzles", async (req, res) => {
  if (!databaseRequired(res)) return;
  try {
    await ensureSchema();
    const requestedLimit = Number(req.query.limit ?? 60);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.floor(requestedLimit), 1), 100) : 60;
    const result = await pool!.query(
      `SELECT id, title, author, difficulty, puzzle, solution, plays, created_at
       FROM community_puzzles
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit],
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

  const { title, difficulty, puzzle, solution } = parsed.data;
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

  try {
    await ensureSchema();
    const result = await pool!.query(
      `INSERT INTO community_puzzles (title, author, difficulty, puzzle, solution, owner_id)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
       RETURNING id, title, author, difficulty, puzzle, solution, plays, created_at`,
      [title, authUser.name, difficulty, JSON.stringify(puzzle), JSON.stringify(solution), authUser.id],
    );
    res.status(201).json({ puzzle: result.rows[0] });
  } catch (error) {
    console.error("Publishing puzzle failed:", error);
    res.status(500).json({ error: "Could not publish the puzzle. Check your database connection." });
  }
});

app.post("/api/community/puzzles/:id/play", async (req, res) => {
  if (!databaseRequired(res)) return;
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid puzzle id." });
  }
  try {
    await ensureSchema();
    const result = await pool!.query(
      "UPDATE community_puzzles SET plays = plays + 1 WHERE id = $1 RETURNING plays",
      [req.params.id],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Puzzle not found." });
    res.json({ plays: result.rows[0]!.plays });
  } catch (error) {
    console.error("Puzzle play count failed:", error);
    res.status(500).json({ error: "Could not update the play count." });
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
