import { useEffect, useState } from "react";
import { AlertCircle, Medal, RefreshCw, Trophy } from "lucide-react";
import type { Difficulty } from "../../../packages/sudoku/src/index";

const API_BASE_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");
type Score = {
  name: string;
  difficulty: Difficulty;
  elapsed_seconds: number;
  total_seconds: number;
  paused_seconds: number;
  pause_count: number;
  resume_count: number;
  mistakes: number;
  hints_used: number;
  source_type: "standard" | "daily" | "community";
  performance_score: number | string;
  completed_at: string;
};
type Filter = "all" | Difficulty;

function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

export default function LeaderboardView({ signedInName }: { signedInName?: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [scores, setScores] = useState<Score[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadScores(nextFilter = filter, signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const query = nextFilter === "all" ? "" : `?difficulty=${nextFilter}`;
      const response = await fetch(`${API_BASE_URL}/api/leaderboard${query}`, { signal });
      const payload = await response.json() as { scores?: Score[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not load the leaderboard.");
      if (!signal?.aborted) setScores(payload.scores ?? []);
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Could not load the leaderboard.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadScores(filter, controller.signal);
    return () => controller.abort();
  }, [filter]);

  return <section className="leaderboard-view">
    <div className="feature-heading">
      <div><span className="section-kicker">THE SUDOKU STUDIO TABLE</span><h2>Good solves need more than speed.</h2><p>Each player's best result per difficulty is ranked by total time, pauses, resumes, mistakes and hints used.</p></div>
      <div className="feature-heading-icon"><Trophy size={22}/></div>
    </div>
    <div className="leaderboard-scoring">
      <b>How ranking works</b>
      <span>Lower penalty time wins: total time + 15s per pause + 5s per resume + 45s per mistake + 90s per hint.</span>
      <small>Active time and paused time are saved separately. The total time includes both.</small>
    </div>
    <div className="leaderboard-toolbar"><div className="leaderboard-filters" aria-label="Filter leaderboard">
      {(["all", "easy", "medium", "hard", "expert"] as Filter[]).map((item) => <button type="button" key={item} className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>{item === "all" ? "All levels" : item}</button>)}
    </div><button type="button" className="refresh-button" onClick={() => void loadScores()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="leaderboard-error"><AlertCircle size={15}/>{error}</div>}
    <div className="leaderboard-table-wrap">
      <table className="leaderboard-table leaderboard-detail-table">
        <thead><tr><th>RANK</th><th>PLAYER</th><th>LEVEL</th><th>ACTIVE / TOTAL</th><th>PAUSED</th><th>PAUSES / RESUMES</th><th>MISTAKES</th><th>HINTS</th><th>PENALTY TIME</th></tr></thead>
        <tbody>{loading ? <tr><td colSpan={9} className="leaderboard-empty">Loading the leaderboard…</td></tr> : scores.length ? scores.map((score, index) => <tr key={`${score.name}-${score.difficulty}-${index}`} className={signedInName && score.name === signedInName ? "you" : ""}>
          <td><span className={`rank-number rank-${index + 1}`}>{index === 0 ? <Medal size={16}/> : index + 1}</span></td>
          <td><b>{score.name}</b>{signedInName && score.name === signedInName && <small>YOU</small>}<em>{score.source_type}</em></td>
          <td><span className={`difficulty-pill ${score.difficulty}`}>{score.difficulty}</span></td>
          <td className="score-time">{formatTime(score.elapsed_seconds)} / {formatTime(score.total_seconds)}</td>
          <td>{formatTime(score.paused_seconds)}</td>
          <td>{score.pause_count} / {score.resume_count}</td>
          <td>{score.mistakes}</td><td>{score.hints_used}</td>
          <td className="score-time">{formatTime(Number(score.performance_score))}</td>
        </tr>) : <tr><td colSpan={9} className="leaderboard-empty">No completed puzzles yet. Finish a puzzle while signed in to claim your place.</td></tr>}</tbody>
      </table>
    </div>
    <div className="leaderboard-note"><Trophy size={16}/><span>Only each player's best result per difficulty appears. Scores are submitted by the game client and intended for friendly progress tracking, not anti-cheat competition.</span></div>
  </section>;
}
