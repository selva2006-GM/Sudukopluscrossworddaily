import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dns from "node:dns";
import net from "node:net";
import cors from "cors";
import express from "express";
import { Pool } from "pg";
import { z } from "zod";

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

app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));

const gridSchema = z.array(
  z.array(z.number().int().min(0).max(9)).length(9)
).length(9);
const solutionSchema = z.array(
  z.array(z.number().int().min(1).max(9)).length(9)
).length(9);

const publishSchema = z.object({
  title: z.string().trim().min(3).max(60),
  author: z.string().trim().min(2).max(32).default("Guest"),
  difficulty: z.enum(["easy", "medium", "hard", "expert"]),
  puzzle: gridSchema,
  solution: solutionSchema,
});

let schemaPromise: Promise<void> | null = null;

async function ensureSchema(): Promise<void> {
  if (!pool) throw new Error("DATABASE_NOT_CONFIGURED");
  if (!schemaPromise) {
    schemaPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS community_puzzles (
        id BIGSERIAL PRIMARY KEY,
        title VARCHAR(60) NOT NULL,
        author VARCHAR(32) NOT NULL DEFAULT 'Guest',
        difficulty VARCHAR(10) NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard', 'expert')),
        puzzle JSONB NOT NULL,
        solution JSONB NOT NULL,
        plays INTEGER NOT NULL DEFAULT 0 CHECK (plays >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS community_puzzles_created_at_idx
        ON community_puzzles (created_at DESC);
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

app.post("/api/community/puzzles", async (req, res) => {
  if (!databaseRequired(res)) return;
  const parsed = publishSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Check the puzzle details and try again.",
      issues: parsed.error.flatten(),
    });
  }

  const { title, author, difficulty, puzzle, solution } = parsed.data;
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
      `INSERT INTO community_puzzles (title, author, difficulty, puzzle, solution)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       RETURNING id, title, author, difficulty, puzzle, solution, plays, created_at`,
      [title, author, difficulty, JSON.stringify(puzzle), JSON.stringify(solution)],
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
