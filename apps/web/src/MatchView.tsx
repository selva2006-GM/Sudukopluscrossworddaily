import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Clock3, Flag, LoaderCircle, LogIn, MessageCircle, RefreshCw, Send, ShieldCheck, Swords, Trophy, XCircle } from "lucide-react";
import { getConflicts, isComplete, type Grid } from "../../../packages/sudoku/src/index";

type MatchUser = { id: string; name: string; email: string };
type Rating = { rating: number; wins: number; losses: number; draws: number };
type MatchLeader = { name: string; rating: number; wins: number; losses: number; draws: number };
type MatchResult = {
  outcome: "win" | "loss" | "draw";
  elapsedSeconds: number;
  mistakes: number;
  ratingBefore: number | null;
  ratingAfter: number | null;
  ratingChange: number | null;
};
type MatchSnapshot = {
  id: string;
  puzzle: Grid;
  startedAt: string;
  deadlineAt: string;
  timeLimitSeconds: number;
  me: { name: string; rating: number };
  opponent: { name: string; rating: number; finished: boolean; elapsedSeconds: number | null; mistakes: number | null };
  result: MatchResult | null;
  bothFinished: boolean;
};
type ChatMessage = { id: number; user_id: string | number; author: string; body: string; created_at: string };

async function requestJson<T>(apiBaseUrl: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  });
  const payload = await response.json().catch(() => ({})) as T & {
    error?: string; diagnostic?: string; dbCode?: string; dbDetail?: string; dbHint?: string;
  };
  if (!response.ok) {
    const diagnostics = [
      payload.diagnostic,
      payload.dbCode ? `PostgreSQL ${payload.dbCode}` : "",
      payload.dbDetail,
      payload.dbHint,
    ].filter(Boolean);
    const detail = diagnostics.length ? ` · ${diagnostics.join(" · ")}` : "";
    throw new Error((payload.error || "The match service could not complete that request.") + detail);
  }
  return payload;
}

function formatMatchTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  return `${String(minutes).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

type Props = {
  apiBaseUrl: string;
  user: MatchUser | null;
  onSignIn: () => void;
};

export default function MatchView({ apiBaseUrl, user, onSignIn }: Props) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [leaders, setLeaders] = useState<MatchLeader[]>([]);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [match, setMatch] = useState<MatchSnapshot | null>(null);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [matchLoadError, setMatchLoadError] = useState("");
  const [grid, setGrid] = useState<Grid>([]);
  const [selected, setSelected] = useState<[number, number] | null>(null);
  const [mistakes, setMistakes] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(20 * 60);
  const [confirmResign, setConfirmResign] = useState(false);
  const [resigning, setResigning] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const loadedMatchId = useRef<string | null>(null);
  const finishSentFor = useRef<string | null>(null);
  const conflicts = useMemo(() => grid.length ? getConflicts(grid) : new Set<string>(), [grid]);
  const filled = useMemo(() => grid.length ? grid.flat().filter(Boolean).length : 0, [grid]);
  const complete = useMemo(() => grid.length === 9 && isComplete(grid), [grid]);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    const payload = await requestJson<{ rating: Rating; leaderboard: MatchLeader[] }>(apiBaseUrl, "/api/matchmaking/profile");
    setRating(payload.rating);
    setLeaders(payload.leaderboard ?? []);
  }, [apiBaseUrl, user]);

  const refreshMatch = useCallback(async (id: string) => {
    const payload = await requestJson<{ match: MatchSnapshot }>(apiBaseUrl, `/api/matches/${encodeURIComponent(id)}`);
    const next = payload.match;
    if (loadedMatchId.current !== next.id) {
      loadedMatchId.current = next.id;
      finishSentFor.current = null;
      setGrid(next.puzzle.map((row) => [...row]));
      setMistakes(0);
      setSelected(null);
    }
    setMatch(next);
    setMatchLoadError("");
    setSeconds(Math.max(0, Math.floor((Date.now() - new Date(next.startedAt).getTime()) / 1000)));
    setRemainingSeconds(Math.max(0, Math.ceil((new Date(next.deadlineAt).getTime() - Date.now()) / 1000)));
    if (next.bothFinished) void refreshProfile().catch(() => undefined);
  }, [apiBaseUrl, refreshProfile]);

  const refreshQueue = useCallback(async () => {
    const payload = await requestJson<{ matched: boolean; waiting: boolean; matchId?: string }>(apiBaseUrl, "/api/matchmaking/status");
    if (payload.matched && payload.matchId) {
      setMatchId(payload.matchId);
      setSearching(false);
    } else {
      setSearching(Boolean(payload.waiting));
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    if (!user) {
      setRating(null);
      setLeaders([]);
      setMatchId(null);
      setMatch(null);
      setSearching(false);
      return;
    }
    let active = true;
    Promise.all([
      requestJson<{ rating: Rating; leaderboard: MatchLeader[] }>(apiBaseUrl, "/api/matchmaking/profile"),
      requestJson<{ matched: boolean; waiting: boolean; matchId?: string }>(apiBaseUrl, "/api/matchmaking/status"),
    ]).then(([profile, status]) => {
      if (!active) return;
      setRating(profile.rating);
      setLeaders(profile.leaderboard ?? []);
      setSearching(Boolean(status.waiting));
      if (status.matched && status.matchId) setMatchId(status.matchId);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load matchmaking.");
    });
    return () => { active = false; };
  }, [apiBaseUrl, user]);

  useEffect(() => {
    if (!user || matchId || !searching) return;
    const timer = window.setInterval(() => {
      void refreshQueue().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not check the queue."));
    }, 1800);
    return () => window.clearInterval(timer);
  }, [user, matchId, searching, refreshQueue]);

  useEffect(() => {
    if (!user || !matchId) return;
    void refreshMatch(matchId).catch((reason: unknown) => setMatchLoadError(reason instanceof Error ? reason.message : "Could not load the match."));
    const timer = window.setInterval(() => {
      void refreshMatch(matchId).catch((reason: unknown) => setMatchLoadError(reason instanceof Error ? reason.message : "Could not refresh the match."));
    }, 1400);
    return () => window.clearInterval(timer);
  }, [user, matchId, refreshMatch]);

  useEffect(() => {
    if (!matchId || !user) return;
    const loadMessages = () => requestJson<{ messages: ChatMessage[] }>(apiBaseUrl, `/api/matches/${encodeURIComponent(matchId)}/chat`)
      .then((payload) => setMessages(payload.messages ?? []))
      .catch(() => undefined);
    void loadMessages();
    const timer = window.setInterval(() => { void loadMessages(); }, 1200);
    return () => window.clearInterval(timer);
  }, [apiBaseUrl, matchId, user]);

  useEffect(() => {
    if (!match || match.result) return;
    const timer = window.setInterval(() => {
      setSeconds(Math.max(0, Math.floor((Date.now() - new Date(match.startedAt).getTime()) / 1000)));
      setRemainingSeconds(Math.max(0, Math.ceil((new Date(match.deadlineAt).getTime() - Date.now()) / 1000)));
    }, 500);
    return () => window.clearInterval(timer);
  }, [match]);

  const joinMatchmaking = async () => {
    if (!user || busy) return;
    setBusy(true);
    setError("");
    try {
      const payload = await requestJson<{ matched: boolean; waiting: boolean; matchId?: string }>(apiBaseUrl, "/api/matchmaking/join", { method: "POST" });
      setSearching(Boolean(payload.waiting));
      if (payload.matched && payload.matchId) {
        setMatchId(payload.matchId);
        setSearching(false);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not enter matchmaking.");
    } finally {
      setBusy(false);
    }
  };

  const leaveQueue = async () => {
    setBusy(true);
    try {
      await requestJson(apiBaseUrl, "/api/matchmaking/leave", { method: "POST" });
      setSearching(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not leave matchmaking.");
    } finally {
      setBusy(false);
    }
  };

  const submitFinish = useCallback(async (finishedGrid: Grid, mistakeCount: number, id: string) => {
    if (finishSentFor.current === id) return;
    finishSentFor.current = id;
    setBusy(true);
    setError("");
    try {
      await requestJson(apiBaseUrl, `/api/matches/${encodeURIComponent(id)}/finish`, {
        method: "POST",
        body: JSON.stringify({ grid: finishedGrid, mistakes: mistakeCount }),
      });
      await refreshMatch(id);
      await refreshProfile().catch(() => undefined);
    } catch (reason) {
      finishSentFor.current = null;
      setError(reason instanceof Error ? reason.message : "Could not submit the completed grid.");
    } finally {
      setBusy(false);
    }
  }, [apiBaseUrl, refreshMatch, refreshProfile]);

  useEffect(() => {
    if (complete && match && !match.result && !busy) {
      void submitFinish(grid, mistakes, match.id);
    }
  }, [complete, grid, mistakes, match, busy, submitFinish]);

  const enterDigit = (digit: number) => {
    if (!match || match.result || busy || !selected || grid.length !== 9) return;
    const [row, col] = selected;
    if (match.puzzle[row]?.[col] !== 0) return;
    const next = grid.map((line) => [...line]);
    next[row]![col] = digit;
    if (getConflicts(next).size > 0) setMistakes((count) => count + 1);
    setGrid(next);
  };

  const eraseCell = () => {
    if (!match || match.result || busy || !selected || grid.length !== 9) return;
    const [row, col] = selected;
    if (match.puzzle[row]?.[col] !== 0) return;
    const next = grid.map((line) => [...line]);
    next[row]![col] = 0;
    setGrid(next);
  };

  useEffect(() => {
    const handleMatchKeys = (event: KeyboardEvent) => {
      if (!match || match.result || busy) return;
      const target = event.target;
      if (target instanceof HTMLElement &&
          (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement &&
          activeElement !== document.body &&
          !activeElement.closest(".match-sudoku-board, .match-number-pad")) return;
      if (/^[1-9]$/.test(event.key)) {
        event.preventDefault();
        enterDigit(Number(event.key));
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        eraseCell();
      }
    };
    window.addEventListener("keydown", handleMatchKeys);
    return () => window.removeEventListener("keydown", handleMatchKeys);
  }, [match, busy, enterDigit, eraseCell]);

  const resignMatch = async () => {
    if (!matchId || resigning || match?.result) return;
    setResigning(true);
    setError("");
    try {
      await requestJson<{ result: MatchResult }>(apiBaseUrl, "/api/matches/" + encodeURIComponent(matchId) + "/resign", { method: "POST" });
      setConfirmResign(false);
      await refreshMatch(matchId);
      await refreshProfile().catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not resign from this match.");
    } finally {
      setResigning(false);
    }
  };

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!matchId || !chatDraft.trim() || chatBusy) return;
    setChatBusy(true);
    try {
      const payload = await requestJson<{ message: ChatMessage }>(apiBaseUrl, `/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: "POST",
        body: JSON.stringify({ message: chatDraft.trim() }),
      });
      setMessages((current) => [...current.filter((item) => item.id !== payload.message.id), payload.message]);
      setChatDraft("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send the message.");
    } finally {
      setChatBusy(false);
    }
  };

  const startNextMatch = async () => {
    setMatch(null);
    setMatchId(null);
    setConfirmResign(false);
    setRemainingSeconds(20 * 60);
    setMessages([]);
    setGrid([]);
    loadedMatchId.current = null;
    finishSentFor.current = null;
    await refreshProfile().catch(() => undefined);
  };

  if (!user) {
    return <section className="match-page">
      <div className="match-intro"><span className="section-kicker">SUDOKU DUEL · 1 VS 1</span><h2>Race another mind.</h2><p>Get the same puzzle, solve faster, chat while you play, and climb a separate Match Rating ladder.</p></div>
      <div className="match-login-card"><div className="match-emblem"><Swords size={27}/></div><h3>Sign in to enter the arena.</h3><p>Matches need a verified Sudoku Studio account so wins, losses, and ratings belong to the right player.</p><button type="button" className="match-primary" onClick={onSignIn}><LogIn size={15}/> Sign in or create account</button></div>
    </section>;
  }

  return <section className="match-page">
    <div className="match-page-heading">
      <div className="match-intro"><span className="section-kicker">SUDOKU DUEL · 1 VS 1</span><h2>Race another mind.</h2><p>Both players receive the same medium puzzle. First valid solve wins · 20-minute limit.</p></div>
      <div className="match-rating-card"><span className="section-kicker">YOUR MATCH RATING</span><strong>{rating?.rating ?? "—"}</strong><div><span>{rating?.wins ?? 0} wins</span><span>{rating?.losses ?? 0} losses</span></div><small>Starting rating · 1200</small></div>
    </div>

    {error && <div className="match-error" role="alert"><XCircle size={15}/>{error}</div>}

    {!matchId && <div className="match-lobby-grid">
      <section className="match-panel match-queue-panel">
        <div className="match-panel-icon"><Swords size={22}/></div>
        <span className="section-kicker">QUICK MATCH</span>
        <h3>{searching ? "Finding your opponent…" : "Ready for a duel?"}</h3>
        <p>{searching ? "You are in the queue. We are pairing you with a player near your Match Rating." : "Enter matchmaking and you will be paired with another signed-in player. Both of you start the same generated puzzle together."}</p>
        {searching ? <><div className="match-searching"><LoaderCircle size={17}/> Searching for an opponent</div><button type="button" className="match-secondary" onClick={() => void leaveQueue()} disabled={busy}>Cancel search</button></> : <button type="button" className="match-primary" onClick={() => void joinMatchmaking()} disabled={busy}><Swords size={15}/> {busy ? "Connecting…" : "Find an opponent"}</button>}
        <div className="match-rule-list"><span><ShieldCheck size={14}/> Same puzzle for both players</span><span><MessageCircle size={14}/> Private match chat</span><span><Trophy size={14}/> Separate Elo rating</span><span><Clock3 size={14}/> 20-minute time limit</span></div>
      </section>

      <section className="match-panel match-leaderboard-panel">
        <div className="match-leaderboard-title"><div><span className="section-kicker">THE ARENA LADDER</span><h3>Top Match Ratings</h3></div><button type="button" onClick={() => void refreshProfile().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh ratings."))} aria-label="Refresh Match Ratings"><RefreshCw size={15}/></button></div>
        {leaders.length ? <div className="match-leaderboard">{leaders.map((item, index) => <div className="match-leader-row" key={item.name}><span className="match-rank">{index + 1}</span><span className="match-leader-name"><b>{item.name}</b><small>{item.wins}W · {item.losses}L</small></span><strong>{item.rating}</strong></div>)}</div> : <p className="match-empty">The ladder is waiting for its first rated games.</p>}
      </section>
    </div>}

    {matchId && match && <div className="match-arena">
      <section className="match-game-panel">
        <div className="match-versus-bar">
          <div className="match-player"><span className="match-avatar">{match.me.name.slice(0,1).toUpperCase()}</span><span><b>{match.me.name} (You)</b><small>{match.me.rating} rating</small></span></div>
          <div className="match-versus">VS</div>
          <div className="match-player opponent"><span className="match-avatar">{match.opponent.name.slice(0,1).toUpperCase()}</span><span><b>{match.opponent.name}</b><small>{match.opponent.rating} rating</small></span></div>
        </div>
        <div className="match-clock-row">
          <span><Clock3 size={15}/> {formatMatchTime(seconds)} elapsed</span>
          <span className={remainingSeconds <= 120 ? "match-time-left urgent" : "match-time-left"}>Time left {formatMatchTime(remainingSeconds)}</span>
          <span>{filled}/81 cells · {mistakes} mistakes</span>
        </div>
        <div className="match-progress-track"><span style={{ width: `${Math.min(100, (filled / 81) * 100)}%` }}/></div>
        <div className="match-sudoku-board" role="grid" aria-label="1 versus 1 Sudoku board">
          {grid.length === 9 && grid.map((row, r) => row.map((value, c) => {
            const key = `${r}-${c}`;
            const chosen = selected?.[0] === r && selected?.[1] === c;
            const fixed = match.puzzle[r]?.[c] !== 0;
            return <button key={key} type="button" role="gridcell" aria-label={`Row ${r+1}, column ${c+1}, ${value || "empty"}`} disabled={Boolean(match.result) || busy || fixed || remainingSeconds <= 0}
              className={`match-cell ${c===2||c===5 ? "box-right" : ""} ${r===2||r===5 ? "box-bottom" : ""} ${chosen ? "selected" : ""} ${fixed ? "given" : "editable"} ${conflicts.has(key) ? "conflict" : ""}`}
              onClick={() => setSelected([r,c])}>{value || ""}</button>;
          }))}
        </div>
        {!match.result && <><div className="match-number-pad">{[1,2,3,4,5,6,7,8,9].map((digit) => <button type="button" key={digit} onClick={() => enterDigit(digit)} disabled={!selected || busy || remainingSeconds <= 0}>{digit}</button>)}<button type="button" className="match-erase" onClick={eraseCell} disabled={!selected || busy || remainingSeconds <= 0}>Erase</button></div><p className="match-keyboard-hint">Keyboard: click an empty cell, then press <kbd>1–9</kbd>. <kbd>Backspace</kbd> or <kbd>Delete</kbd> clears it.</p></>}
        {busy && complete && <p className="match-submitting"><LoaderCircle size={14}/> Checking your finish with the match server…</p>}
        {match.result && <div className={`match-result-banner ${match.result.outcome === "win" ? "won" : match.result.outcome === "loss" ? "lost" : "draw"}`}>
          <Trophy size={21}/><div><b>{match.result.outcome === "win" ? "You won the race!" : match.result.outcome === "draw" ? "Time is up — it’s a draw." : "You lost the race."}</b>
            <span>{match.result.ratingChange === null ? "Match result recorded. Rating will update when both players have finished." : `Match Rating ${match.result.ratingChange > 0 ? "+" : ""}${match.result.ratingChange} · now ${match.result.ratingAfter}`}</span>
            {match.bothFinished && <small>Both players finished · your time {formatMatchTime(match.result.elapsedSeconds)} · {match.result.mistakes} mistakes</small>}
          </div>
        </div>}
      </section>

      <aside className="match-side-panel">
        <section className="match-panel match-opponent-panel">
          <span className="section-kicker">OPPONENT STATUS</span>
          {!match.result ? <><b>Status hidden during the race</b><p>You will see whether your opponent has finished only after you finish your own grid.</p></> :
            match.opponent.finished ? <><b className="match-status-finished">Opponent finished</b><p>Time: {formatMatchTime(match.opponent.elapsedSeconds ?? 0)} · {match.opponent.mistakes ?? 0} mistakes.</p></> :
            <><b>Opponent is still solving</b><p>Your finish is recorded. The match rating will settle when the other board is complete.</p></>}
          {!match.result && <small className="match-privacy-note"><ShieldCheck size={12}/> Their completion status is kept private from you.</small>}
        </section>
        {!match.result && <section className="match-panel match-resign-panel">
          {confirmResign ? <>
            <b>Resign this match?</b>
            <p>Your opponent will be awarded the win and your Match Rating will decrease.</p>
            <div className="match-resign-actions">
              <button type="button" className="match-secondary" onClick={() => setConfirmResign(false)} disabled={resigning}>Keep playing</button>
              <button type="button" className="match-resign-confirm" onClick={() => void resignMatch()} disabled={resigning}>{resigning ? "Resigning…" : "Confirm resignation"}</button>
            </div>
          </> : <button type="button" className="match-resign-trigger" onClick={() => setConfirmResign(true)}><Flag size={14}/> Resign match</button>}
        </section>}
        <section className="match-panel match-chat-panel">
          <div className="match-chat-heading"><div><span className="section-kicker">PRIVATE MATCH ROOM</span><h3>Chat</h3></div><MessageCircle size={18}/></div>
          <div className="match-chat-messages" aria-live="polite">
            {messages.length ? messages.map((message) => <div className={String(message.user_id) === user.id ? "match-chat-message mine" : "match-chat-message"} key={message.id}><b>{message.author}</b><span>{message.body}</span><small>{new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></div>) : <p className="match-empty">Say hello while you solve. Keep it friendly.</p>}
          </div>
          <form className="match-chat-form" onSubmit={(event) => void sendMessage(event)}>
            <input value={chatDraft} onChange={(event) => setChatDraft(event.target.value)} maxLength={280} placeholder="Message your opponent…" aria-label="Chat message"/>
            <button type="submit" disabled={!chatDraft.trim() || chatBusy} aria-label="Send message"><Send size={15}/></button>
          </form>
        </section>
        {match.bothFinished && <button type="button" className="match-primary match-next-button" onClick={() => void startNextMatch()}><Swords size={15}/> Back to matchmaking</button>}
      </aside>
    </div>}
    {matchId && !match && (matchLoadError
      ? <div className="match-panel match-loading match-load-failed"><p>{matchLoadError}</p><button type="button" className="match-secondary" onClick={() => void refreshMatch(matchId).catch((reason: unknown) => setMatchLoadError(reason instanceof Error ? reason.message : "Could not load the match."))}><RefreshCw size={14}/> Retry loading match</button></div>
      : <div className="match-panel match-loading"><LoaderCircle size={20}/> Preparing your shared Sudoku board…</div>)}
  </section>;
}
