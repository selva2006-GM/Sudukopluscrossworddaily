import { useEffect, useState } from "react";
import { AlertCircle, Medal, RefreshCw, Trophy } from "lucide-react";
import type { Difficulty } from "../../../packages/sudoku/src/index";

const API_BASE_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");
type Score = { name: string; difficulty: Difficulty; elapsed_seconds: number; mistakes: number; completed_at: string };
type Filter = "all" | Difficulty;

function formatTime(totalSeconds: number): string {
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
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
      <div><span className="section-kicker">THE SUDOKU STUDIO TABLE</span><h2>Good thinking, well timed.</h2><p>Best verified-account solve per difficulty. Ties are decided by fewer mistakes.</p></div>
      <div className="feature-heading-icon"><Trophy size={22}/></div>
    </div>
    <div className="leaderboard-toolbar"><div className="leaderboard-filters" aria-label="Filter leaderboard">
      {(["all", "easy", "medium", "hard", "expert"] as Filter[]).map((item) => <button type="button" key={item} className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>{item === "all" ? "All levels" : item}</button>)}
    </div><button type="button" className="refresh-button" onClick={() => void loadScores()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="leaderboard-error"><AlertCircle size={15}/>{error}</div>}
    <div className="leaderboard-table-wrap">
      <table className="leaderboard-table"><thead><tr><th>RANK</th><th>PLAYER</th><th>LEVEL</th><th>TIME</th><th>MISTAKES</th></tr></thead>
        <tbody>{loading ? <tr><td colSpan={5} className="leaderboard-empty">Loading the leaderboard…</td></tr> : scores.length ? scores.map((score, index) => <tr key={`${score.name}-${score.difficulty}-${index}`} className={signedInName && score.name === signedInName ? "you" : ""}>
          <td><span className={`rank-number rank-${index + 1}`}>{index === 0 ? <Medal size={16}/> : index + 1}</span></td>
          <td><b>{score.name}</b>{signedInName && score.name === signedInName && <small>YOU</small>}</td>
          <td><span className={`difficulty-pill ${score.difficulty}`}>{score.difficulty}</span></td><td className="score-time">{formatTime(score.elapsed_seconds)}</td><td>{score.mistakes}</td>
        </tr>) : <tr><td colSpan={5} className="leaderboard-empty">No completed puzzles yet. Finish a puzzle while signed in to claim your place.</td></tr>}</tbody>
      </table>
    </div>
    <div className="leaderboard-note"><Trophy size={16}/><span>Only your best time for each difficulty is shown. Finish a puzzle while signed in to submit a result.</span></div>
  </section>;
}
