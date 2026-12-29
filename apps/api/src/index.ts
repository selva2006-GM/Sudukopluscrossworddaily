import "dotenv/config";
import express from "express";
import cors from "cors";

const app = express();
const port = Number(process.env.PORT ?? 4000);
app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", app: "sudoku-studio-api", timestamp: new Date().toISOString() });
});

app.get("/api", (_req, res) => {
  res.json({ name: "SUDOKU STUDIO API", version: "0.1.0", phase: 1 });
});

app.listen(port, () => {
  console.log(`SUDOKU STUDIO API listening on http://localhost:${port}`);
});
