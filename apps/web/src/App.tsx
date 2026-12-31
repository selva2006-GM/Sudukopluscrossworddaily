import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { RotateCcw, Undo2, Redo2, Pencil, Eraser, Pause, Play, Lightbulb, Sparkles, Trophy, Flame, Settings2, ChevronDown, Check, X, CalendarDays, Users, Music2, Volume2, VolumeX, ImagePlus, ScanLine, Trash2, Copy, AlertCircle, CheckCircle2, Grid3X3, UserRound, Mail, Lock, LogOut, Heart, Share2 } from "lucide-react";
import { cloneGrid, createEmptyGrid, countSolutions, generatePuzzle, getConflicts, isComplete, solveGrid, type Difficulty, type Grid } from "../../../packages/sudoku/src/index";
import { scanSudoku } from "./services/ocr";
import PuzzleSelectView from "./PuzzleSelectView";
import LearnView from "./LearnView";
import LeaderboardView from "./LeaderboardView";
import MatchView from "./MatchView";

type Notes = Record<string, number[]>;
type Snapshot = { grid: Grid; notes: Notes };
type AppView = "play" | "select" | "learn" | "leaderboard" | "daily" | "community" | "matches";
type AuthUser = { id: string; name: string; email: string };
type AuthMode = "login" | "register" | "verify" | "forgot" | "reset";
type CommunityPuzzle = {
  id: string | number;
  title: string;
  author: string;
  difficulty: Difficulty;
  puzzle: Grid;
  solution: Grid;
  plays: number;
  solves: number;
  likes: number;
  liked_by_me: boolean;
  category: string;
  note: string;
  created_at: string;
};
type AmbientMusicEngine = {
  context: AudioContext;
  master: GainNode;
  timer: number;
};

function createAmbientMusicEngine(): AmbientMusicEngine {
  const context = new AudioContext();
  const master = context.createGain();
  master.gain.value = 0;
  master.connect(context.destination);

  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1450;
  filter.Q.value = 0.45;
  filter.connect(master);

  // Original, softly synthesized ambient progression (no external music or tracks).
  const progression = [
    [60, 64, 67, 71], // C major 7
    [57, 60, 64, 67], // A minor 7
    [53, 57, 60, 64], // F major 7
    [55, 59, 62, 69], // G 6
  ];
  let beat = 0;

  const playTone = (midi: number, startAt: number, duration: number, level: number) => {
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(440 * Math.pow(2, (midi - 69) / 12), startAt);
    envelope.gain.setValueAtTime(0.0001, startAt);
    envelope.gain.exponentialRampToValueAtTime(level, startAt + 0.16);
    envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    oscillator.connect(envelope);
    envelope.connect(filter);
    oscillator.start(startAt);
    oscillator.stop(startAt + duration + 0.08);
  };

  const tick = () => {
    const chord = progression[Math.floor(beat / 4) % progression.length]!;
    const slot = beat % 4;
    const startAt = context.currentTime + 0.04;

    if (slot === 0) {
      chord.forEach((note, index) => playTone(note + 12, startAt, 2.8, index === 0 ? 0.052 : 0.032));
      playTone(chord[0]! - 12, startAt, 2.2, 0.06);
    }

    const melody = [chord[2]! + 12, chord[1]! + 12, chord[3]! + 12, chord[2]! + 12];
    playTone(melody[slot]!, startAt, 1.0, 0.075);
    beat++;
  };

  tick();
  const timer = window.setInterval(tick, 760);
  return { context, master, timer };
}

const API_BASE_URL = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/$/, "");

function getDailyDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

async function fetchCommunityPuzzles(signal?: AbortSignal): Promise<CommunityPuzzle[]> {
  const response = await fetch(`${API_BASE_URL}/api/community/puzzles`, { signal, credentials: "include" });
  const payload = await response.json() as { puzzles?: CommunityPuzzle[]; error?: string };
  if (!response.ok) throw new Error(payload.error || "Could not load community puzzles.");
  return payload.puzzles ?? [];
}

const initial = generatePuzzle("easy");
const keyOf = (r: number, c: number) => `${r}-${c}`;

export default function App() {
  const [difficulty, setDifficulty] = useState<Difficulty>("easy");
  const [puzzle, setPuzzle] = useState<Grid>(() => cloneGrid(initial.puzzle));
  const [solution, setSolution] = useState<Grid>(() => cloneGrid(initial.solution));
  const [grid, setGrid] = useState<Grid>(() => cloneGrid(initial.puzzle));
  const [selected, setSelected] = useState<[number, number] | null>([0, 2]);
  const [notes, setNotes] = useState<Notes>({});
  const [noteMode, setNoteMode] = useState(false);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [seconds, setSeconds] = useState(0);
  const [paused, setPaused] = useState(false);
  const [pausedSeconds, setPausedSeconds] = useState(0);
  const [pauseCount, setPauseCount] = useState(0);
  const [resumeCount, setResumeCount] = useState(0);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [activePuzzleSource, setActivePuzzleSource] = useState<"standard" | "daily" | "community">("standard");
  const [activeCommunityPuzzleId, setActiveCommunityPuzzleId] = useState<string | null>(null);
  const [mistakes, setMistakes] = useState(0);
  const [showMistakes, setShowMistakes] = useState(true);
  const [message, setMessage] = useState("A little focus goes a long way.");
  const [showSettings, setShowSettings] = useState(false);
  const [confirmation, setConfirmation] = useState<null | { kind: "restart" } | { kind: "new"; level: Difficulty }>(null);
  const [activeView, setActiveView] = useState<AppView>("play");
  const [dailyStarted, setDailyStarted] = useState(false);
  const [currentTitle, setCurrentTitle] = useState("Easy puzzle");
  const dailyDateKey = useMemo(() => getDailyDateKey(), []);
  const dailyPuzzle = useMemo(() => generatePuzzle("medium", dailyDateKey), [dailyDateKey]);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [authName, setAuthName] = useState("");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authConfirmPassword, setAuthConfirmPassword] = useState("");
  const [authResetToken, setAuthResetToken] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [communityPuzzles, setCommunityPuzzles] = useState<CommunityPuzzle[]>([]);
  const [communityLoading, setCommunityLoading] = useState(false);
  const [communityError, setCommunityError] = useState("");
  const [communityNotice, setCommunityNotice] = useState("");
  const [publishTitle, setPublishTitle] = useState("");
  const [publishNote, setPublishNote] = useState("");
  const [publishDifficulty, setPublishDifficulty] = useState<Difficulty>("easy");
  const [publishing, setPublishing] = useState(false);
  const [likingPuzzleId, setLikingPuzzleId] = useState<string | null>(null);
  const [communitySearch, setCommunitySearch] = useState("");
  const [communityDifficultyFilter, setCommunityDifficultyFilter] = useState<"all" | Difficulty>("all");
  const [communitySort, setCommunitySort] = useState<"recent" | "popular" | "liked" | "solved">("recent");
  const [communityCategoryFilter, setCommunityCategoryFilter] = useState<"all" | string>("all");
  const [customGrid, setCustomGrid] = useState<Grid>(() => createEmptyGrid());
  const [customSource, setCustomSource] = useState<"manual" | "image">("manual");
  const [customValidation, setCustomValidation] = useState<"idle" | "valid" | "invalid">("idle");
  const [customValidationMessage, setCustomValidationMessage] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState("");
  const [ocrNotice, setOcrNotice] = useState("");
  const [ocrImageName, setOcrImageName] = useState("");
  const [ocrPreview, setOcrPreview] = useState<string | null>(null);
  const [ocrConfidence, setOcrConfidence] = useState<number[][]>([]);
  const [ocrNeedsReview, setOcrNeedsReview] = useState(false);
  const [musicOn, setMusicOn] = useState(false);
  const [musicVolume, setMusicVolume] = useState(0.32);
  const musicRef = useRef<AmbientMusicEngine | null>(null);
  const leaderboardSavedRef = useRef(false);
  const communitySolveSavedRef = useRef(false);
  const activeTimeSecondsRef = useRef(0);
  const activeSegmentStartedAtRef = useRef<number | null>(Date.now());
  const pausedStartedAtRef = useRef<number | null>(null);
  const pausedSecondsRef = useRef(0);

  const conflicts = useMemo(() => getConflicts(grid), [grid]);
  const complete = useMemo(() => isComplete(grid), [grid]);
  const fixed = useMemo(() => puzzle.map((row) => row.map((v) => v !== 0)), [puzzle]);
  const selectedValue = selected ? grid[selected[0]]?.[selected[1]] ?? 0 : 0;
  const customConflicts = useMemo(() => getConflicts(customGrid), [customGrid]);
  const customClueCount = useMemo(() => customGrid.flat().filter((value) => value !== 0).length, [customGrid]);
  const customPuzzleText = useMemo(
    () => customGrid.map((row) => row.map((value) => value || "0").join("")).join("\n"),
    [customGrid]
  );
  const lowConfidenceCount = useMemo(
    () => customGrid.reduce((total, row, rowIndex) => total + row.filter((value, colIndex) =>
      value !== 0 && (ocrConfidence[rowIndex]?.[colIndex] ?? 0) < 65
    ).length, 0),
    [customGrid, ocrConfidence]
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verificationToken = params.get("verifyToken");
    const passwordToken = params.get("resetToken");

    if (verificationToken) {
      params.delete("verifyToken");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
      setAuthOpen(true);
      setAuthMode("login");
      setAuthNotice("Verifying your email address…");
      void fetch(`${API_BASE_URL}/api/auth/verify-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: verificationToken }),
      }).then(async (response) => {
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not verify your email.");
        setAuthMode("login");
        setAuthNotice(payload.message || "Email verified. You can now sign in.");
      }).catch((error: unknown) => {
        setAuthMode("login");
        setAuthError(error instanceof Error ? error.message : "Could not verify your email.");
        setAuthNotice("");
      });
    } else if (passwordToken) {
      params.delete("resetToken");
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
      setAuthResetToken(passwordToken);
      setAuthMode("reset");
      setAuthOpen(true);
      setAuthNotice("Choose a new password for your account.");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/api/auth/me`, { credentials: "include", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = await response.json() as { user?: AuthUser | null };
        if (!controller.signal.aborted) setAuthUser(payload.user ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAuthUser(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setAuthLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (complete) return;
    const timer = window.setInterval(() => {
      if (paused) {
        const currentPaused = pausedSecondsRef.current
          + (pausedStartedAtRef.current === null ? 0 : (Date.now() - pausedStartedAtRef.current) / 1000);
        setPausedSeconds(Math.floor(currentPaused));
      } else {
        setSeconds(currentActiveSeconds());
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [paused, complete]);

  useEffect(() => {
    const engine = musicRef.current;
    if (engine) {
      engine.master.gain.setTargetAtTime(musicOn ? musicVolume : 0, engine.context.currentTime, 0.28);
    }
  }, [musicOn, musicVolume]);

  useEffect(() => () => {
    const engine = musicRef.current;
    if (engine) {
      window.clearInterval(engine.timer);
      void engine.context.close();
      musicRef.current = null;
    }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (activeView !== "play" && !(activeView === "daily" && dailyStarted)) return;
      if (confirmation) { if (event.key === "Escape") setConfirmation(null); return; }
      if (event.key >= "1" && event.key <= "9") { event.preventDefault(); enterNumber(Number(event.key)); }
      else if (event.key === "Backspace" || event.key === "Delete" || event.key === "0") { event.preventDefault(); erase(); }
      else if (event.key.toLowerCase() === "n") setNoteMode((v) => !v);
      else if (event.key === "ArrowUp") moveSelection(-1, 0);
      else if (event.key === "ArrowDown") moveSelection(1, 0);
      else if (event.key === "ArrowLeft") moveSelection(0, -1);
      else if (event.key === "ArrowRight") moveSelection(0, 1);
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); undo(); }
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (complete) setMessage("Beautifully done. Puzzle completed!");
  }, [complete]);

  useEffect(() => {
    if (!complete) return;
    if (!authUser) {
      if (activeCommunityPuzzleId) setMessage("Puzzle solved. Sign in to add your solve to the community count and leaderboard.");
      return;
    }

    const activeElapsed = Math.max(1, Math.floor(
      activeTimeSecondsRef.current
      + (activeSegmentStartedAtRef.current === null ? 0 : (Date.now() - activeSegmentStartedAtRef.current) / 1000)
    ));
    const pausedElapsed = Math.max(0, Math.floor(pausedSecondsRef.current));
    const totalElapsed = Math.max(activeElapsed, activeElapsed + pausedElapsed);
    const requests: Promise<void>[] = [];

    if (!leaderboardSavedRef.current) {
      leaderboardSavedRef.current = true;
      requests.push(fetch(`${API_BASE_URL}/api/leaderboard/scores`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          difficulty,
          elapsedSeconds: activeElapsed,
          totalSeconds: totalElapsed,
          pausedSeconds: pausedElapsed,
          pauseCount,
          resumeCount,
          mistakes,
          hintsUsed,
          puzzleTitle: currentTitle,
          sourceType: activePuzzleSource,
          sourcePuzzleId: activeCommunityPuzzleId ? Number(activeCommunityPuzzleId) : null,
        }),
      }).then(async (response) => {
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not save your leaderboard result.");
      }));
    }

    if (activeCommunityPuzzleId && !communitySolveSavedRef.current) {
      communitySolveSavedRef.current = true;
      requests.push(fetch(`${API_BASE_URL}/api/community/puzzles/${activeCommunityPuzzleId}/solve`, {
        method: "POST",
        credentials: "include",
      }).then(async (response) => {
        const payload = await response.json() as { solves?: number; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not record the community solve.");
        setCommunityPuzzles((items) => items.map((item) => String(item.id) === activeCommunityPuzzleId
          ? { ...item, solves: payload.solves ?? item.solves }
          : item));
      }));
    }

    void Promise.all(requests)
      .then(() => setMessage("Your solve and performance details have been saved."))
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Puzzle solved, but a result could not be saved."));
  }, [complete, authUser, activeCommunityPuzzleId, activePuzzleSource, difficulty, pauseCount, resumeCount, mistakes, hintsUsed, currentTitle]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedPuzzleId = params.get("puzzle");
    if (!sharedPuzzleId || !/^\\d+$/.test(sharedPuzzleId)) return;

    const controller = new AbortController();
    setMessage("Opening the puzzle your friend shared…");
    fetch(`${API_BASE_URL}/api/community/puzzles/${encodeURIComponent(sharedPuzzleId)}`, {
      credentials: "include",
      signal: controller.signal,
    }).then(async (response) => {
      const payload = await response.json() as { puzzle?: CommunityPuzzle; error?: string };
      if (!response.ok || !payload.puzzle) throw new Error(payload.error || "This shared puzzle is no longer available.");
      if (controller.signal.aborted) return;

      const nextParams = new URLSearchParams(window.location.search);
      nextParams.delete("puzzle");
      const nextUrl = `${window.location.pathname}${nextParams.toString() ? `?${nextParams.toString()}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
      setCommunityPuzzles((items) => items.some((item) => String(item.id) === String(payload.puzzle!.id))
        ? items
        : [payload.puzzle!, ...items]);
      playCommunityPuzzle(payload.puzzle!);
      setMessage(`A friend shared “${payload.puzzle.title}” with you. Enjoy the puzzle!`);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setCommunityError(error instanceof Error ? error.message : "Could not open the shared puzzle.");
      setActiveView("community");
    });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (activeView !== "community" && activeView !== "select") return;
    const controller = new AbortController();
    setCommunityLoading(true);
    setCommunityError("");
    fetchCommunityPuzzles(controller.signal)
      .then((items) => setCommunityPuzzles(items))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setCommunityError(error instanceof Error ? error.message : "Could not load community puzzles.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setCommunityLoading(false);
      });
    return () => controller.abort();
  }, [activeView]);

  function toggleMusic() {
    if (musicOn) {
      setMusicOn(false);
      return;
    }
    try {
      if (!musicRef.current) musicRef.current = createAmbientMusicEngine();
      void musicRef.current.context.resume();
      setMusicOn(true);
      setMessage("A calm little soundtrack for the next few squares.");
    } catch {
      setMessage("Audio is not available in this browser session.");
    }
  }

  function currentActiveSeconds(): number {
    return Math.max(0, Math.floor(
      activeTimeSecondsRef.current
      + (activeSegmentStartedAtRef.current === null ? 0 : (Date.now() - activeSegmentStartedAtRef.current) / 1000)
    ));
  }

  function togglePause() {
    const now = Date.now();
    if (paused) {
      if (pausedStartedAtRef.current !== null) {
        pausedSecondsRef.current += (now - pausedStartedAtRef.current) / 1000;
      }
      setPausedSeconds(Math.floor(pausedSecondsRef.current));
      pausedStartedAtRef.current = null;
      activeSegmentStartedAtRef.current = now;
      setResumeCount((count) => count + 1);
      setPaused(false);
      setMessage("Welcome back. Your active timer has resumed.");
      return;
    }
    if (activeSegmentStartedAtRef.current !== null) {
      activeTimeSecondsRef.current += (now - activeSegmentStartedAtRef.current) / 1000;
      activeSegmentStartedAtRef.current = null;
    }
    setSeconds(Math.floor(activeTimeSecondsRef.current));
    pausedStartedAtRef.current = now;
    setPauseCount((count) => count + 1);
    setPaused(true);
    setMessage("Puzzle paused. Your active time is safe.");
  }

  function remember() {
    setHistory((items) => [...items.slice(-99), { grid: cloneGrid(grid), notes: { ...notes } }]);
    setFuture([]);
  }

  function enterNumber(value: number) {
    if (!selected || paused || complete) return;
    const [row, col] = selected;
    if (fixed[row]?.[col]) return;
    remember();
    if (noteMode) {
      const key = keyOf(row, col);
      setNotes((old) => {
        const next = { ...old };
        const current = next[key] ?? [];
        next[key] = current.includes(value) ? current.filter((n) => n !== value) : [...current, value].sort();
        if (next[key].length === 0) delete next[key];
        return next;
      });
      return;
    }
    const next = cloneGrid(grid);
    next[row]![col] = value;
    setGrid(next);
    setNotes((old) => { const copy = { ...old }; delete copy[keyOf(row, col)]; return copy; });
    if (solution[row]?.[col] !== value) {
      setMistakes((m) => m + 1);
      setMessage("Not quite — take another look.");
    } else setMessage("Nice placement.");
  }

  function erase() {
    if (!selected || paused || complete) return;
    const [row, col] = selected;
    if (fixed[row]?.[col]) return;
    remember();
    const next = cloneGrid(grid); next[row]![col] = 0; setGrid(next);
    setNotes((old) => { const copy = { ...old }; delete copy[keyOf(row, col)]; return copy; });
  }

  function undo() {
    if (!history.length) return;
    const previous = history[history.length - 1]!;
    setFuture((items) => [{ grid: cloneGrid(grid), notes: { ...notes } }, ...items]);
    setGrid(cloneGrid(previous.grid)); setNotes(previous.notes); setHistory((items) => items.slice(0, -1));
  }
  function redo() {
    if (!future.length) return;
    const next = future[0]!;
    setHistory((items) => [...items, { grid: cloneGrid(grid), notes: { ...notes } }]);
    setGrid(cloneGrid(next.grid)); setNotes(next.notes); setFuture((items) => items.slice(1));
  }
  function moveSelection(dr: number, dc: number) {
    if (!selected) return;
    setSelected([(selected[0] + dr + 9) % 9, (selected[1] + dc + 9) % 9]);
  }
  function loadPuzzle(nextPuzzle: Grid, nextSolution: Grid, level: Difficulty, title: string, source: "standard" | "daily" | "community" = "standard", communityId: string | null = null) {
    leaderboardSavedRef.current = false;
    communitySolveSavedRef.current = false;
    activeTimeSecondsRef.current = 0;
    activeSegmentStartedAtRef.current = Date.now();
    pausedStartedAtRef.current = null;
    pausedSecondsRef.current = 0;
    setActivePuzzleSource(source);
    setActiveCommunityPuzzleId(communityId);
    setPausedSeconds(0);
    setPauseCount(0);
    setResumeCount(0);
    setHintsUsed(0);
    setDifficulty(level);
    setCurrentTitle(title);
    setPuzzle(cloneGrid(nextPuzzle));
    setSolution(cloneGrid(nextSolution));
    setGrid(cloneGrid(nextPuzzle));
    setNotes({});
    setHistory([]);
    setFuture([]);
    setSeconds(0);
    setMistakes(0);
    setPaused(false);
    setNoteMode(false);
    setSelected([0, 0]);
    setMessage("A fresh grid. Make it yours.");
  }

  function newGame(level = difficulty) {
    const generated = generatePuzzle(level);
    loadPuzzle(generated.puzzle, generated.solution, level, `${level.charAt(0).toUpperCase() + level.slice(1)} puzzle`);
    setDailyStarted(false);
    setActiveView("play");
  }

  function startDailyChallenge() {
    loadPuzzle(dailyPuzzle.puzzle, dailyPuzzle.solution, "medium", "Daily challenge", "daily");
    setDailyStarted(true);
    setActiveView("daily");
  }

  function playCommunityPuzzle(item: CommunityPuzzle) {
    loadPuzzle(item.puzzle, item.solution, item.difficulty, item.title, "community", String(item.id));
    setDailyStarted(false);
    setActiveView("play");
    setCommunityPuzzles((items) => items.map((puzzleItem) =>
      puzzleItem.id === item.id ? { ...puzzleItem, plays: puzzleItem.plays + 1 } : puzzleItem
    ));
    void fetch(`${API_BASE_URL}/api/community/puzzles/${item.id}/play`, { method: "POST" }).catch(() => undefined);
  }


  function updateCustomCell(row: number, col: number, rawValue: string) {
    const cleaned = rawValue.replace(/[^1-9]/g, "").slice(-1);
    const value = cleaned ? Number(cleaned) : 0;
    setCustomGrid((current) => current.map((line, rowIndex) =>
      rowIndex === row ? line.map((cell, colIndex) => colIndex === col ? value : cell) : line
    ));
    setCustomValidation("idle");
    setCustomValidationMessage("");
  }

  function inspectCustomPuzzle(): { solution: Grid | null; error: string } {
    if (customClueCount === 0) return { solution: null, error: "Enter or scan some clue numbers first." };
    if (customConflicts.size > 0) {
      return { solution: null, error: `Fix the ${customConflicts.size} highlighted conflicting cells before checking this puzzle.` };
    }
    const solutions = countSolutions(customGrid, 2);
    if (solutions === 0) return { solution: null, error: "This grid has no valid Sudoku solution. Check the entered clues." };
    if (solutions > 1) return { solution: null, error: "This grid has more than one solution. Add more clues to make it unique." };
    const solved = solveGrid(customGrid);
    if (!solved) return { solution: null, error: "The puzzle could not be solved. Review the clue numbers and try again." };
    return { solution: solved, error: "" };
  }

  function checkCustomPuzzle() {
    const result = inspectCustomPuzzle();
    if (!result.solution) {
      setCustomValidation("invalid");
      setCustomValidationMessage(result.error);
      return;
    }
    setCustomValidation("valid");
    setCustomValidationMessage("Valid puzzle — exactly one solution found. It is ready to share.");
  }

  function resetCustomPuzzle() {
    setCustomGrid(createEmptyGrid());
    setOcrConfidence([]);
    setOcrNeedsReview(false);
    setOcrImageName("");
    setOcrPreview(null);
    setOcrError("");
    setOcrNotice("");
    setCustomValidation("idle");
    setCustomValidationMessage("");
  }

  async function handleSudokuImage(file?: File) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setOcrError("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setOcrError("The image must be smaller than 10 MB.");
      return;
    }

    setCustomSource("image");
    setOcrError("");
    setOcrNotice("");
    setOcrBusy(true);
    setOcrImageName(file.name);
    setCustomValidation("idle");
    setCustomValidationMessage("");

    const reader = new FileReader();
    reader.onload = () => setOcrPreview(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(file);

    try {
      const result = await scanSudoku(file);
      const invalidRowIndex = result.grid.findIndex(
        (row) => !Array.isArray(row) || row.length !== 9
      );
      if (invalidRowIndex !== -1) {
        const row = result.grid[invalidRowIndex];
        throw new Error(
          `OCR returned an invalid row ${invalidRowIndex + 1} (${Array.isArray(row) ? row.length : "not an array"} cells; expected 9).`
        );
      }

      const invalidCell = result.grid
        .flatMap((row, rowIndex) => row.map((value, colIndex) => ({ value, rowIndex, colIndex })))
        .find(({ value }) => !Number.isInteger(value) || value < 0 || value > 9);

      if (invalidCell) {
        const { value, rowIndex, colIndex } = invalidCell;
        throw new Error(
          `OCR returned invalid value "${String(value)}" (${typeof value}) at row ${rowIndex + 1}, column ${colIndex + 1}. Update and restart the OCR service, then scan again.`
        );
      }
      setCustomGrid(cloneGrid(result.grid));
      setOcrConfidence(result.confidence);
      setOcrNeedsReview(result.needs_review);
      const clues = result.recognized_count ?? result.grid.flat().filter((value) => value > 0).length;
      const method = result.detection_method === "grid-lines" ? "grid-line fallback" : result.detection_method === "line-projection" ? "line projection fallback" : "perspective detection";
      setOcrNotice(`Detected ${clues} clue numbers with ${method}. Review the editable grid before sharing.`);
    } catch (error) {
      setOcrError(error instanceof Error ? error.message : "Could not scan this image.");
    } finally {
      setOcrBusy(false);
    }
  }

  async function copyCustomPuzzleText() {
    try {
      await navigator.clipboard.writeText(customPuzzleText);
      setMessage("Puzzle text copied to the clipboard.");
    } catch {
      setMessage("Clipboard is unavailable. Select the puzzle text and copy it manually.");
    }
  }

  function openAuth(mode: AuthMode = "login") {
    setAuthMode(mode);
    setAuthError("");
    setAuthNotice("");
    setAuthPassword("");
    setAuthConfirmPassword("");
    setAuthOpen(true);
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError("");
    try {
      if (authMode === "verify") {
        const response = await fetch(`${API_BASE_URL}/api/auth/verification/resend`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: authEmail.trim() }),
        });
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not resend the verification email.");
        setAuthNotice(payload.message || "Check your inbox for a verification link.");
        return;
      }

      if (authMode === "forgot") {
        const response = await fetch(`${API_BASE_URL}/api/auth/password/forgot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: authEmail.trim() }),
        });
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not request a password reset.");
        setAuthNotice(payload.message || "If a verified account exists, a reset link will be sent.");
        return;
      }

      if (authMode === "reset") {
        if (authPassword !== authConfirmPassword) {
          setAuthError("The passwords do not match.");
          return;
        }
        const response = await fetch(`${API_BASE_URL}/api/auth/password/reset`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: authResetToken, password: authPassword }),
        });
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not reset your password.");
        setAuthMode("login");
        setAuthPassword("");
        setAuthConfirmPassword("");
        setAuthResetToken("");
        setAuthNotice(payload.message || "Password updated. Sign in with your new password.");
        return;
      }

      const isRegister = authMode === "register";
      const response = await fetch(`${API_BASE_URL}/api/auth/${isRegister ? "register" : "login"}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isRegister
          ? { name: authName.trim(), email: authEmail.trim(), password: authPassword }
          : { email: authEmail.trim(), password: authPassword }),
      });
      const payload = await response.json() as {
        user?: AuthUser;
        error?: string;
        code?: string;
        message?: string;
        emailSent?: boolean;
      };

      if (isRegister && response.ok) {
        setAuthMode("verify");
        setAuthPassword("");
        setAuthNotice(payload.message || "Your account was created. Check your inbox for the verification link.");
        return;
      }

      if (!response.ok || !payload.user) {
        if (payload.code === "EMAIL_NOT_VERIFIED") {
          setAuthMode("verify");
          setAuthNotice("Your email is not verified yet. Request a new verification link below.");
          setAuthError("");
          return;
        }
        throw new Error(payload.error || "Could not authenticate your account.");
      }

      setAuthUser(payload.user);
      setAuthOpen(false);
      setAuthPassword("");
      setAuthConfirmPassword("");
      setAuthError("");
      setAuthNotice("");
      setMessage("Welcome back to Sudoku Studio.");
      setCommunityNotice(`Signed in as ${payload.user.name}.`);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not complete that account action.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/logout`, { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error("Could not sign out. Please try again.");
      setAuthUser(null);
      setAuthOpen(false);
      setMessage("You have signed out. Enjoy your next puzzle.");
      setCommunityNotice("You are signed out. You can still play and browse the library.");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not sign out.");
    }
  }

  async function shareCommunityPuzzle(item: CommunityPuzzle) {
    const shareUrl = new URL(window.location.href);
    shareUrl.search = "";
    shareUrl.searchParams.set("puzzle", String(item.id));
    shareUrl.hash = "";
    const url = shareUrl.toString();
    const shareTitle = `${item.title} · Sudoku Studio`;
    const shareText = `Try this ${item.difficulty} Sudoku puzzle shared by ${item.author} on Sudoku Studio.`;

    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: shareTitle, text: shareText, url });
        setCommunityNotice(`Shared “${item.title}”.`);
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      setCommunityNotice("Puzzle link copied. Paste it into WhatsApp, Telegram, email, or any message to a friend.");
    } catch {
      const textArea = document.createElement("textarea");
      textArea.value = url;
      textArea.setAttribute("readonly", "");
      textArea.style.position = "fixed";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.select();
      const copied = document.execCommand("copy");
      textArea.remove();
      if (copied) {
        setCommunityNotice("Puzzle link copied. Paste it into a message to share with a friend.");
      } else {
        window.prompt("Copy this Sudoku Studio puzzle link:", url);
      }
    }
  }

  async function togglePuzzleLike(item: CommunityPuzzle) {
    if (!authUser) {
      openAuth("login");
      setAuthError("Sign in with a verified account to like community puzzles.");
      return;
    }
    if (likingPuzzleId) return;
    const puzzleId = String(item.id);
    setLikingPuzzleId(puzzleId);
    try {
      const response = await fetch(`${API_BASE_URL}/api/community/puzzles/${item.id}/like`, {
        method: "POST",
        credentials: "include",
      });
      const payload = await response.json() as { liked?: boolean; likes?: number; error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not update your like.");
      setCommunityPuzzles((items) => items.map((puzzleItem) => String(puzzleItem.id) === puzzleId
        ? { ...puzzleItem, liked_by_me: Boolean(payload.liked), likes: payload.likes ?? puzzleItem.likes }
        : puzzleItem));
    } catch (error) {
      setCommunityError(error instanceof Error ? error.message : "Could not update your like.");
    } finally {
      setLikingPuzzleId(null);
    }
  }

  async function publishPuzzle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authUser) {
      openAuth("login");
      setAuthError("Sign in to share your puzzle with the community.");
      return;
    }
    if (publishTitle.trim().length < 3 || publishing) return;

    const checked = inspectCustomPuzzle();
    if (!checked.solution) {
      setCustomValidation("invalid");
      setCustomValidationMessage(checked.error);
      return;
    }

    setCustomValidation("valid");
    setCustomValidationMessage("Puzzle checked. Publishing to the Community library…");
    setPublishing(true);
    setCommunityError("");
    setCommunityNotice("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/community/puzzles`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: publishTitle.trim(),
          difficulty: publishDifficulty,
          note: publishNote.trim(),
          puzzle: customGrid,
          solution: checked.solution,
        }),
      });
      const payload = await response.json() as { puzzle?: CommunityPuzzle; error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not publish this puzzle.");
      setCommunityNotice(`“${payload.puzzle?.title ?? publishTitle}” is now in the community library.`);
      setPublishTitle("");
      setPublishNote("");
      resetCustomPuzzle();
      const items = await fetchCommunityPuzzles();
      setCommunityPuzzles(items);
    } catch (error) {
      setCommunityError(error instanceof Error ? error.message : "Could not publish this puzzle.");
    } finally {
      setPublishing(false);
    }
  }
  function resetGame() {
    activeTimeSecondsRef.current = 0;
    activeSegmentStartedAtRef.current = Date.now();
    pausedStartedAtRef.current = null;
    pausedSecondsRef.current = 0;
    leaderboardSavedRef.current = false;
    communitySolveSavedRef.current = false;
    setGrid(cloneGrid(puzzle));
    setNotes({});
    setHistory([]);
    setFuture([]);
    setSeconds(0);
    setPausedSeconds(0);
    setPauseCount(0);
    setResumeCount(0);
    setHintsUsed(0);
    setMistakes(0);
    setPaused(false);
    setMessage("Back to a clean slate.");
  }
  function hint() {
    if (!selected || paused || complete) return;
    const [row, col] = selected;
    if (fixed[row]?.[col] || grid[row]?.[col]) { setMessage("Choose an empty cell for a hint."); return; }
    remember(); const next = cloneGrid(grid); next[row]![col] = solution[row]![col]!; setGrid(next); setHintsUsed((count) => count + 1);
    setNotes((old) => { const copy = { ...old }; delete copy[keyOf(row, col)]; return copy; });
    setMessage("A little nudge in the right direction.");
  }
  const formatTime = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const filled = grid.flat().filter(Boolean).length;
  const progress = Math.round((filled / 81) * 100);
  const visibleCommunityPuzzles = useMemo(() => {
    const term = communitySearch.trim().toLocaleLowerCase();
    return communityPuzzles
      .filter((item) => {
        const matchesDifficulty = communityDifficultyFilter === "all" || item.difficulty === communityDifficultyFilter;
        const matchesCategory = communityCategoryFilter === "all" || item.category === communityCategoryFilter;
        const matchesSearch = !term || item.title.toLocaleLowerCase().includes(term)
          || item.author.toLocaleLowerCase().includes(term)
          || item.note.toLocaleLowerCase().includes(term);
        return matchesDifficulty && matchesCategory && matchesSearch;
      })
      .sort((a, b) => {
        if (communitySort === "popular") return b.plays - a.plays || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        if (communitySort === "liked") return b.likes - a.likes || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        if (communitySort === "solved") return b.solves - a.solves || new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
  }, [communityPuzzles, communitySearch, communityDifficultyFilter, communityCategoryFilter, communitySort]);

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#home" aria-label="Sudoku Studio home"><span className="brand-mark"><span/><span/><span/><span/></span><span>SUDOKU <b>STUDIO</b></span></a>
      <nav className="top-nav" aria-label="Main navigation">
        <button className={activeView === "play" ? "active" : ""} aria-current={activeView === "play" ? "page" : undefined} onClick={() => setActiveView("play")}>Play</button>
        <button className={activeView === "select" ? "active" : ""} aria-current={activeView === "select" ? "page" : undefined} onClick={() => setActiveView("select")}>Puzzles</button>
        <button className={activeView === "learn" ? "active" : ""} aria-current={activeView === "learn" ? "page" : undefined} onClick={() => setActiveView("learn")}>Learn</button>
        <button className={activeView === "leaderboard" ? "active" : ""} aria-current={activeView === "leaderboard" ? "page" : undefined} onClick={() => setActiveView("leaderboard")}>Ranks</button>
        <button className={activeView === "matches" ? "active" : ""} aria-current={activeView === "matches" ? "page" : undefined} onClick={() => setActiveView("matches")}>1 vs 1</button>
        <button className={activeView === "daily" ? "active" : ""} aria-current={activeView === "daily" ? "page" : undefined} onClick={() => setActiveView("daily")}>Daily</button>
        <button className={activeView === "community" ? "active" : ""} aria-current={activeView === "community" ? "page" : undefined} onClick={() => setActiveView("community")}>Community</button>
      </nav>
      <div className="top-actions">
        <button className={`music-toggle ${musicOn ? "is-playing" : ""}`} onClick={toggleMusic} aria-pressed={musicOn} aria-label={musicOn ? "Pause ambient music" : "Play ambient music"} title="Toggle original ambient music">
          {musicOn ? <Volume2 size={16}/> : <VolumeX size={16}/>}<span>Music</span><i/>
        </button>
        {musicOn && <label className="music-volume" title="Music volume"><Volume2 size={13}/><input aria-label="Music volume" type="range" min="0" max="1" step="0.01" value={musicVolume} onChange={(event) => setMusicVolume(Number(event.target.value))}/></label>}
        <button className="icon-button settings-button" onClick={() => setShowSettings((v) => !v)} aria-label="Settings"><Settings2 size={18}/></button>
        <button type="button" className="profile-chip" onPointerDown={(event) => { if (event.button === 0) openAuth("login"); }} onClick={() => openAuth("login")} aria-haspopup="dialog" aria-expanded={authOpen} aria-label={authUser ? "Open your account" : "Sign in or create an account"}>
          <span className="avatar">{authUser ? authUser.name.slice(0, 1).toUpperCase() : "G"}</span>
          <span>{authLoading ? "…" : authUser?.name ?? "Guest"}</span>
          <ChevronDown size={14}/>
        </button>
      </div>
    </header>

    <section className="hero">
      <div>
        <div className="eyebrow"><Sparkles size={13}/> {activeView === "daily" ? "ONE SHARED GRID, EVERY DAY" : activeView === "community" ? "MADE BY PLAYERS, SHARED WITH EVERYONE" : activeView === "select" ? "FIND THE RIGHT LEVEL FOR TODAY" : activeView === "learn" ? "PRACTICE THE CRAFT OF SOLVING" : activeView === "leaderboard" ? "CELEBRATE CAREFUL, CONSISTENT SOLVES" : activeView === "matches" ? "THE 1 VS 1 SUDOKU ARENA" : "A QUIETER KIND OF COMPETITION"}</div>
        <h1>{activeView === "daily" ? <>One puzzle,<br/><em>every day.</em></> : activeView === "community" ? <>Find your next<br/><em>favourite grid.</em></> : activeView === "select" ? <>Choose your<br/><em>next challenge.</em></> : activeView === "learn" ? <>Think clearly,<br/><em>solve calmly.</em></> : activeView === "leaderboard" ? <>The best solves<br/><em>rise to the top.</em></> : activeView === "matches" ? <>One grid,<br/><em>one opponent.</em></> : <>Make room for<br/><em>one more</em> thought.</>}</h1>
        <p>{activeView === "daily" ? "A fresh challenge, refreshed at midnight UTC." : activeView === "community" ? "Discover puzzles made by the Sudoku Studio community." : activeView === "select" ? "Fresh grids, four difficulty levels, and puzzles from the community." : activeView === "learn" ? "Learn the patterns behind every satisfying placement." : activeView === "leaderboard" ? "Your best time at each level earns its place here." : activeView === "matches" ? "Race head-to-head, chat privately, and earn a separate Elo-style Match Rating." : "Find your rhythm, one square at a time."}</p>
      </div>
      <div className="hero-stamp"><span>THE DAILY<br/>RITUAL</span><div className="stamp-grid">{Array.from({length:9},(_,i)=><i key={i} className={i===4||i===0||i===8?"filled":""}/>)}</div></div>
    </section>

    {(activeView === "play" || (activeView === "daily" && dailyStarted)) && <section className="game-layout" id="play">
      <div className="board-column">
        <div className="board-heading"><div><span className="section-kicker">{activeView === "daily" ? `DAILY CHALLENGE · ${dailyDateKey}` : "YOUR PUZZLE"}</span><h2>{currentTitle}</h2></div><div className="difficulty-wrap"><span className={`difficulty-dot ${difficulty}`}/><select aria-label="Difficulty" value={difficulty} onChange={(e) => setConfirmation({ kind: "new", level: e.target.value as Difficulty })}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option><option value="expert">Expert</option></select><ChevronDown size={14}/></div></div>
        <div className={`sudoku-board ${paused ? "is-paused" : ""}`} role="grid" aria-label="Sudoku board">
          {grid.map((row,r) => row.map((value,c) => {
            const isSelected = selected?.[0] === r && selected?.[1] === c;
            const sameValue = value !== 0 && selectedValue === value;
            const related = selected && (selected[0] === r || selected[1] === c || (Math.floor(selected[0]/3) === Math.floor(r/3) && Math.floor(selected[1]/3) === Math.floor(c/3)));
            const conflict = conflicts.has(keyOf(r,c));
            return <button key={keyOf(r,c)} role="gridcell" aria-label={`Row ${r+1}, column ${c+1}, ${value || "empty"}`} aria-selected={isSelected} className={`cell ${c===2||c===5?"box-right":""} ${r===2||r===5?"box-bottom":""} ${related?"related":""} ${isSelected?"selected":""} ${sameValue?"same-value":""} ${fixed[r]?.[c]?"given":"editable"} ${conflict && showMistakes?"conflict":""}`} onClick={() => !paused && setSelected([r,c])}>
              {paused ? <span className="cell-hidden">·</span> : value || (notes[keyOf(r,c)]?.length ? <span className="notes-grid">{Array.from({length:9},(_,i)=><i key={i}>{notes[keyOf(r,c)]?.includes(i+1)?i+1:""}</i>)}</span> : "")}
            </button>;
          }))}
          {paused && <div className="pause-overlay"><div><Pause size={25}/><b>Take a breath.</b><span>Your puzzle is paused.</span><button onClick={togglePause}>Resume puzzle</button></div></div>}
        </div>
        <div className="board-footer"><span><span className="legend-dot given-dot"/> Given</span><span><span className="legend-dot selected-dot"/> Selected</span><span><span className="legend-dot conflict-dot"/> Conflict</span><span className="keyboard-hint">Keyboard ready <kbd>1–9</kbd></span></div>
      </div>

      <aside className="side-panel">
        <div className="timer-card"><div className="timer-top"><span className="section-kicker">TIME ELAPSED</span><span className={`live-indicator ${paused ? "is-paused" : ""}`}><i/> {paused ? "PAUSED" : "IN SESSION"}</span></div><div className="timer-value">{formatTime(seconds)}<span>active</span></div><div className="timer-bottom"><span>{formatTime(seconds + pausedSeconds)} total · {pauseCount} pauses · {resumeCount} resumes</span><button className="text-button" onClick={togglePause}>{paused?<Play size={14}/>:<Pause size={14}/>} {paused?"Resume":"Pause"}</button></div></div>
        <div className="progress-card"><div className="progress-heading"><span className="section-kicker">PUZZLE PROGRESS</span><b>{progress}%</b></div><div className="progress-track"><span style={{width:`${progress}%`}}/></div><div className="progress-meta"><span>{filled} of 81 filled</span><span>{81-filled} remaining</span></div></div>
        <div className="number-card"><div className="number-heading"><div><span className="section-kicker">YOUR NEXT MOVE</span><h3>Choose a number</h3></div><button className={`note-toggle ${noteMode?"active":""}`} onClick={() => setNoteMode((v) => !v)}><Pencil size={14}/> Notes</button></div><div className="number-pad">{Array.from({length:9},(_,i)=>i+1).map((n)=>{const count=grid.flat().filter(v=>v===n).length;return <button key={n} disabled={paused||complete} className={selectedValue===n?"chosen":""} onClick={()=>enterNumber(n)}><b>{n}</b><small>{9-count} left</small></button>;})}</div><div className="tool-row"><button onClick={erase} disabled={paused}><Eraser size={15}/> Erase</button><button onClick={undo} disabled={!history.length}><Undo2 size={15}/> Undo</button><button onClick={redo} disabled={!future.length}><Redo2 size={15}/> Redo</button></div></div>
        <div className="actions-card"><button className="hint-button" onClick={hint} disabled={paused||complete}><Lightbulb size={16}/> Get a hint <span>{hintsUsed} used</span></button><button className="reset-button" onClick={() => setConfirmation({ kind: "restart" })}><RotateCcw size={15}/> Restart puzzle</button><button className="new-game-button" onClick={() => setConfirmation({ kind: "new", level: difficulty })}><Sparkles size={15}/> New puzzle</button></div>
      </aside>
    </section>}

    {activeView === "daily" && !dailyStarted && <section className="daily-view">
      <article className="daily-card">
        <span className="section-kicker">TODAY'S CHALLENGE · {dailyDateKey}</span>
        <h2>A little ritual, just for today.</h2>
        <p>Everyone gets the same medium puzzle for this date. Take your time, make careful notes, and see how far you can get.</p>
        <div className="daily-metrics">
          <div><b>MEDIUM</b><span>Difficulty</span></div>
          <div><b>{dailyPuzzle.puzzle.flat().filter(Boolean).length}</b><span>Starting clues</span></div>
          <div><b>1 / DAY</b><span>Shared puzzle</span></div>
        </div>
        <button className="new-game-button daily-start" onClick={startDailyChallenge}><Play size={15}/> Start today's challenge</button>
      </article>
      <aside className="daily-side-card">
        <div className="daily-mark"><CalendarDays size={22}/></div>
        <span className="section-kicker">THE DAILY RITUAL</span>
        <h3>Small steps. Clear mind.</h3>
        <p>Your daily grid is generated from the date, so everyone opening the challenge today receives the same puzzle.</p>
      </aside>
    </section>}

    {activeView === "select" && <PuzzleSelectView
      communityPuzzles={communityPuzzles}
      onChooseDifficulty={(level) => newGame(level)}
      onStartDaily={() => setActiveView("daily")}
      onPlayCommunity={playCommunityPuzzle}
      onOpenCommunity={() => setActiveView("community")}
      onOpenLearning={() => setActiveView("learn")}
    />}
    {activeView === "learn" && <LearnView/>}
    {activeView === "leaderboard" && <LeaderboardView signedInName={authUser?.name}/>}
    {activeView === "matches" && <MatchView apiBaseUrl={API_BASE_URL} user={authUser} onSignIn={() => openAuth("login")}/>}

    {activeView === "community" && <section className="community-view">
      <div className="community-heading">
        <div><span className="section-kicker">THE PUBLIC PUZZLE LIBRARY</span><h2>A good puzzle deserves to be shared.</h2><p>Publish a fresh grid or pick one from the community collection.</p></div>
        <div className="community-count"><Users size={17}/><span>{communityPuzzles.length} <small>shared puzzles</small></span></div>
      </div>
      <div className="community-layout">
        <form className="publish-card custom-puzzle-card" onSubmit={publishPuzzle}>
          <div className="publish-card-heading">
            <span className="section-kicker">YOUR OWN SUDOKU</span>
            <h3>Build a custom puzzle</h3>
            <p>Enter the clues yourself or scan a Sudoku image. Check the grid, then share it with the community.</p>
          </div>

          <div className="custom-source-tabs" role="tablist" aria-label="Custom puzzle input method">
            <button type="button" role="tab" aria-selected={customSource === "manual"} className={customSource === "manual" ? "active" : ""} onClick={() => setCustomSource("manual")}><Grid3X3 size={14}/> Enter numbers</button>
            <button type="button" role="tab" aria-selected={customSource === "image"} className={customSource === "image" ? "active" : ""} onClick={() => setCustomSource("image")}><ScanLine size={14}/> Scan an image</button>
          </div>

          {customSource === "image" && <div className="ocr-upload-panel">
            <label className="ocr-upload-button">
              <ImagePlus size={18}/>
              <span>{ocrBusy ? "Scanning image…" : "Choose Sudoku image"}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" disabled={ocrBusy} onChange={(event) => { void handleSudokuImage(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }}/>
            </label>
            <p>PNG, JPEG or WebP · up to 10 MB. Use a clear, straight-on photo with the whole 9×9 board visible.</p>
            {ocrImageName && <div className="ocr-file-row">
              {ocrPreview && <img src={ocrPreview} alt="Uploaded Sudoku board" />}
              <span>{ocrImageName}</span>
              <button type="button" onClick={resetCustomPuzzle} aria-label="Clear scanned image"><Trash2 size={14}/></button>
            </div>}
            {ocrBusy && <div className="ocr-progress"><span/> Reading the Sudoku grid with OCR…</div>}
            {ocrError && <p className="ocr-error"><AlertCircle size={14}/> {ocrError}</p>}
            {ocrNotice && <p className="ocr-notice"><CheckCircle2 size={14}/> {ocrNotice}</p>}
          </div>}

          <div className="custom-editor-layout">
            <div className="custom-board-wrap">
              <div className="custom-board-heading"><span className="section-kicker">EDITABLE 9 × 9 GRID</span><b>{customClueCount}/81 clues</b></div>
              <div className="custom-sudoku-board" role="group" aria-label="Custom Sudoku grid">
                {customGrid.map((row, rowIndex) => row.map((value, colIndex) => {
                  const cellKey = keyOf(rowIndex, colIndex);
                  const conflict = customConflicts.has(cellKey);
                  const confidence = ocrConfidence[rowIndex]?.[colIndex] ?? 0;
                  const needsReview = confidence > 0 && confidence < 65;
                  return <input
                    key={cellKey}
                    className={`custom-cell ${colIndex === 2 || colIndex === 5 ? "box-right" : ""} ${rowIndex === 2 || rowIndex === 5 ? "box-bottom" : ""} ${conflict ? "conflict" : ""} ${needsReview ? "low-confidence" : ""}`}
                    aria-label={`Row ${rowIndex + 1}, column ${colIndex + 1}`}
                    aria-invalid={conflict || needsReview}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={1}
                    value={value || ""}
                    onChange={(event) => updateCustomCell(rowIndex, colIndex, event.target.value)}
                    title={conflict ? "This number conflicts with another clue in its row, column, or box." : needsReview ? `OCR confidence: ${Math.round(confidence)}%. Please verify this number.` : `Row ${rowIndex + 1}, column ${colIndex + 1}`}
                  />;
                }))}
              </div>
              <div className="custom-board-legend">
                <span><i className="legend-dot given-dot"/> Entered clue</span>
                <span><i className="legend-dot conflict-dot"/> Conflict</span>
                <span><i className="ocr-review-dot"/> Review OCR</span>
              </div>
            </div>

            <div className="custom-puzzle-tools">
              <div className="custom-tool-heading"><span className="section-kicker">PUZZLE CHECK</span><b>{customClueCount} clues entered</b></div>
              {customConflicts.size > 0
                ? <div className="custom-validation invalid"><AlertCircle size={15}/><span>{customConflicts.size} conflicting cells. Resolve the highlighted numbers.</span></div>
                : <div className="custom-validation neutral"><CheckCircle2 size={15}/><span>No duplicate numbers in any row, column, or 3×3 box.</span></div>}
              {lowConfidenceCount > 0 && <div className="custom-validation warning"><AlertCircle size={15}/><span>{lowConfidenceCount} OCR digits have low confidence. Check the highlighted cells.</span></div>}
              {customValidationMessage && <div className={`custom-validation ${customValidation}`}>{customValidation === "valid" ? <CheckCircle2 size={15}/> : <AlertCircle size={15}/>}<span>{customValidationMessage}</span></div>}

              <div className="custom-tool-actions">
                <button type="button" className="check-custom-button" onClick={checkCustomPuzzle}><Check size={14}/> Check unique solution</button>
                <button type="button" className="clear-custom-button" onClick={resetCustomPuzzle}><Trash2 size={14}/> Clear grid</button>
              </div>

              <label className="custom-text-label">Detected puzzle text <span>0 = empty cell</span></label>
              <textarea className="custom-puzzle-text" value={customPuzzleText} readOnly rows={9} spellCheck={false} aria-label="Puzzle text representation"/>
              <button type="button" className="copy-puzzle-text" onClick={() => void copyCustomPuzzleText()}><Copy size={13}/> Copy puzzle text</button>
            </div>
          </div>

          <div className="custom-share-fields">
            <label>Puzzle title<input value={publishTitle} onChange={(event) => setPublishTitle(event.target.value)} minLength={3} maxLength={60} placeholder="e.g. A quiet Sunday" required/></label>
            <label>Difficulty<select value={publishDifficulty} onChange={(event) => setPublishDifficulty(event.target.value as Difficulty)}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option><option value="expert">Expert</option></select></label>
          </div>
          <label className="publish-note-field">A note about this puzzle (optional)<textarea value={publishNote} onChange={(event) => setPublishNote(event.target.value)} maxLength={500} rows={3} placeholder="Share a clue, a story, or what makes this puzzle interesting…"/></label>
          <div className="publish-category-preview"><span className="section-kicker">AUTOMATIC CATEGORY</span><b>{customClueCount >= 40 ? "Warm-up" : customClueCount >= 34 ? "Beginner" : customClueCount >= 29 ? "Classic" : customClueCount >= 25 ? "Advanced" : "Expert challenge"}</b><small>Assigned from the number of clues in your grid ({customClueCount}/81). You do not need to choose it.</small></div>
          {!authUser && <div className="auth-required-note"><UserRound size={16}/><span>Sign in to publish puzzles. Browsing and playing are always open.</span><button type="button" onClick={() => openAuth("login")}>Sign in</button></div>}
          <button className="new-game-button publish-button" type={authUser ? "submit" : "button"} onClick={!authUser ? () => openAuth("register") : undefined} disabled={authUser ? (publishing || publishTitle.trim().length < 3 || customClueCount === 0 || customConflicts.size > 0) : false}>{publishing ? "Publishing…" : authUser ? <><Sparkles size={15}/> Check and share puzzle</> : <><UserRound size={15}/> Create account to share</>}</button>
          <p className="publish-note">Only puzzles with exactly one valid solution can be shared. OCR results remain editable so you can correct recognition mistakes before publishing.</p>
        </form>
        <div className="library-panel">
          <div className="library-panel-heading"><div><span className="section-kicker">COMMUNITY PICKS</span><h3>Recently shared</h3></div><button className="refresh-button" onClick={() => { setCommunityLoading(true); setCommunityError(""); fetchCommunityPuzzles().then(setCommunityPuzzles).catch((error: unknown) => setCommunityError(error instanceof Error ? error.message : "Could not refresh puzzles.")).finally(() => setCommunityLoading(false)); }}><RotateCcw size={14}/> Refresh</button></div>
          {communityNotice && <p className="community-notice"><Check size={14}/> {communityNotice}</p>}
          {communityError && <div className="community-error"><b>Community connection unavailable</b><span>{communityError}</span><small>Check that the Express API is running and Neon is connected, then refresh this panel.</small></div>}
          {communityPuzzles.length > 0 && <div className="community-filters">
            <label className="community-search"><span className="sr-only">Search puzzles</span><input type="search" value={communitySearch} onChange={(event) => setCommunitySearch(event.target.value)} placeholder="Search by title or creator…"/></label>
            <label><span className="sr-only">Filter by difficulty</span><select value={communityDifficultyFilter} onChange={(event) => setCommunityDifficultyFilter(event.target.value as "all" | Difficulty)}><option value="all">All levels</option><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option><option value="expert">Expert</option></select></label>
            <label><span className="sr-only">Filter by automatic category</span><select value={communityCategoryFilter} onChange={(event) => setCommunityCategoryFilter(event.target.value)}><option value="all">All categories</option><option value="Warm-up">Warm-up</option><option value="Beginner">Beginner</option><option value="Classic">Classic</option><option value="Advanced">Advanced</option><option value="Expert challenge">Expert challenge</option></select></label>
            <label><span className="sr-only">Sort puzzles</span><select value={communitySort} onChange={(event) => setCommunitySort(event.target.value as "recent" | "popular" | "liked" | "solved")}><option value="recent">Newest first</option><option value="popular">Most played</option><option value="liked">Most liked</option><option value="solved">Most solved</option></select></label>
          </div>}
          {communityLoading ? <div className="community-empty">Loading the community library…</div> : communityPuzzles.length === 0 && !communityError ? <div className="community-empty"><Users size={25}/><b>The library is waiting for its first puzzle.</b><span>Be the first to share a grid.</span></div> : visibleCommunityPuzzles.length === 0 && !communityError ? <div className="community-empty"><b>No puzzles match those filters.</b><span>Try another title, creator, or difficulty.</span><button className="clear-filters-button" onClick={() => { setCommunitySearch(""); setCommunityDifficultyFilter("all"); setCommunityCategoryFilter("all"); }}>Clear filters</button></div> : <div className="community-grid">
            {visibleCommunityPuzzles.map((item) => <article className="community-puzzle-card" key={item.id}>
              <div className="community-mini-grid" aria-label="Puzzle preview">{item.puzzle.flat().map((value, index) => <i key={index}>{value || ""}</i>)}</div>
              <div className="community-puzzle-info">
                <div className="community-puzzle-meta"><span className={`difficulty-pill ${item.difficulty}`}>{item.difficulty}</span><span className="category-pill">{item.category}</span></div>
                <h4>{item.title}</h4>
                <p>By {item.author} · {item.puzzle.flat().filter(Boolean).length} clues</p>
                {item.note && <p className="community-puzzle-note">{item.note}</p>}
                <div className="community-engagement"><span><Play size={12}/> {item.plays} played</span><span><CheckCircle2 size={12}/> {item.solves} solved</span><span><Heart size={12}/> {item.likes} likes</span></div>
                <div className="community-card-actions"><button type="button" onClick={() => playCommunityPuzzle(item)}>Play puzzle <Play size={13}/></button><button type="button" className="share-button" onClick={() => void shareCommunityPuzzle(item)} aria-label={`Share ${item.title} with a friend`}><Share2 size={14}/> Share</button><button type="button" className={item.liked_by_me ? "like-button liked" : "like-button"} onClick={() => void togglePuzzleLike(item)} disabled={likingPuzzleId === String(item.id)} aria-label={item.liked_by_me ? "Unlike puzzle" : "Like puzzle"}><Heart size={14} fill={item.liked_by_me ? "currentColor" : "none"}/>{item.liked_by_me ? "Liked" : "Like"}</button></div>
              </div>
            </article>)}
          </div>}
        </div>
      </div>
    </section>}

    {((activeView === "play") || (activeView === "daily" && dailyStarted)) && <section className="bottom-strip"><div className="quote"><span className="quote-mark">“</span><span>{message}</span></div><div className="stats"><div><Flame size={16}/><span><b>{mistakes}</b><small>mistakes</small></span></div><div><Lightbulb size={16}/><span><b>{hintsUsed}</b><small>hints used</small></span></div><div><Pause size={16}/><span><b>{pauseCount} / {resumeCount}</b><small>pauses / resumes</small></span></div><div><Check size={16}/><span><b>{complete?"Complete":"In progress"}</b><small>your status</small></span></div></div></section>}
    {authOpen && <div className="confirm-backdrop auth-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false); }}>
      <section className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <div className="auth-dialog-top">
          <div className="confirm-icon"><UserRound size={19}/></div>
          <button type="button" className="auth-close" onClick={() => setAuthOpen(false)} aria-label="Close account dialog"><X size={17}/></button>
        </div>
        {authUser && authMode !== "reset" ? <>
          <span className="section-kicker">YOUR SUDOKU STUDIO ACCOUNT</span>
          <h3 id="auth-title">Good to see you, {authUser.name}.</h3>
          <p>Your account lets you publish puzzles and keep your community identity.</p>
          <div className="auth-account-email"><Mail size={15}/><span>{authUser.email}</span></div>
          {authError && <p className="auth-error" role="alert">{authError}</p>}
          <button type="button" className="auth-submit auth-signout" onClick={() => void signOut()}><LogOut size={15}/> Sign out</button>
        </> : <>
          <span className="section-kicker">A PLACE FOR YOUR PUZZLES</span>
          <h3 id="auth-title">
            {authMode === "register" ? "Create your account." :
             authMode === "verify" ? "Check your inbox." :
             authMode === "forgot" ? "Reset your password." :
             authMode === "reset" ? "Choose a new password." : "Welcome back."}
          </h3>
          <p>
            {authMode === "register" ? "Join the community, share your own grids, and keep your name with every puzzle." :
             authMode === "verify" ? "Verify your email address before signing in. The link is valid for 24 hours." :
             authMode === "forgot" ? "Enter the email address on your account. We will send a reset link if it is registered and verified." :
             authMode === "reset" ? "Choose a new password with at least 8 characters. This reset link can only be used once." :
             "Sign in to publish puzzles and make the community library yours, too."}
          </p>
          {(authMode === "login" || authMode === "register") && <div className="auth-mode-tabs" role="tablist" aria-label="Account action">
            <button type="button" role="tab" aria-selected={authMode === "login"} className={authMode === "login" ? "active" : ""} onClick={() => { setAuthMode("login"); setAuthError(""); setAuthNotice(""); }}>Sign in</button>
            <button type="button" role="tab" aria-selected={authMode === "register"} className={authMode === "register" ? "active" : ""} onClick={() => { setAuthMode("register"); setAuthError(""); setAuthNotice(""); }}>Create account</button>
          </div>}
          {authNotice && <p className="auth-notice" role="status">{authNotice}</p>}
          <form className="auth-form" onSubmit={submitAuth}>
            {authMode === "register" && <label><span>Your name</span><div><UserRound size={15}/><input autoComplete="name" value={authName} onChange={(event) => setAuthName(event.target.value)} minLength={2} maxLength={32} placeholder="e.g. Selva" required/></div></label>}
            {(authMode !== "reset") && <label><span>Email address</span><div><Mail size={15}/><input type="email" autoComplete="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} maxLength={255} placeholder="you@example.com" required readOnly={authMode === "verify" && Boolean(authEmail)}/></div></label>}
            {(authMode === "login" || authMode === "register" || authMode === "reset") && <label><span>{authMode === "reset" ? "New password" : "Password"}</span><div><Lock size={15}/><input type="password" autoComplete={authMode === "register" || authMode === "reset" ? "new-password" : "current-password"} value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} minLength={authMode === "register" || authMode === "reset" ? 8 : 1} maxLength={128} placeholder={authMode === "register" || authMode === "reset" ? "At least 8 characters" : "Your password"} required/></div></label>}
            {authMode === "reset" && <label><span>Confirm new password</span><div><Lock size={15}/><input type="password" autoComplete="new-password" value={authConfirmPassword} onChange={(event) => setAuthConfirmPassword(event.target.value)} minLength={8} maxLength={128} placeholder="Enter the new password again" required/></div></label>}
            {authError && <p className="auth-error" role="alert">{authError}</p>}
            <button type="submit" className="auth-submit" disabled={authBusy || (authMode === "reset" && !authResetToken)}>
              {authBusy ? "Please wait…" :
               authMode === "register" ? "Create account" :
               authMode === "verify" ? "Resend verification email" :
               authMode === "forgot" ? "Send password reset link" :
               authMode === "reset" ? "Update password" : "Sign in"}
            </button>
          </form>
          {authMode === "login" && <button type="button" className="auth-text-link" onClick={() => { setAuthMode("forgot"); setAuthError(""); setAuthNotice(""); }}>Forgot password?</button>}
          {(authMode === "verify" || authMode === "forgot" || authMode === "reset") && <button type="button" className="auth-text-link" onClick={() => { setAuthMode("login"); setAuthError(""); setAuthNotice(""); setAuthPassword(""); setAuthConfirmPassword(""); setAuthResetToken(""); }}>Back to sign in</button>}
          <p className="auth-footnote">You can keep playing and browsing Community without an account.</p>
        </>}
      </section>
    </div>}
    {confirmation && <div className="confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmation(null); }}><section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><div className="confirm-icon">{confirmation.kind === "restart" ? <RotateCcw size={19}/> : <Sparkles size={19}/>}</div><span className="section-kicker">ONE MOMENT</span><h3 id="confirm-title">{confirmation.kind === "restart" ? "Restart this puzzle?" : "Start a new puzzle?"}</h3><p>{confirmation.kind === "restart" ? "Your entries, notes and timer will be cleared. The original puzzle will stay the same." : `Your current progress will be replaced by a fresh ${confirmation.level} puzzle.`}</p><div className="confirm-actions"><button className="confirm-cancel" onClick={() => setConfirmation(null)}>Cancel</button><button className="confirm-accept" onClick={() => { if (confirmation.kind === "restart") resetGame(); else newGame(confirmation.level); setConfirmation(null); }}>Confirm</button></div></section></div>}
    {showSettings && <div className="settings-popover"><div><b>Game preferences</b><button onClick={() => setShowSettings(false)} aria-label="Close settings"><X size={15}/></button></div><label><input type="checkbox" checked={showMistakes} onChange={(e)=>setShowMistakes(e.target.checked)}/> Highlight conflicts</label><p>More settings and custom themes will arrive in the customization phase.</p></div>}
    {complete && (activeView === "play" || (activeView === "daily" && dailyStarted)) && <div className="completion-toast"><span className="completion-icon"><Trophy size={20}/></span><div><b>Puzzle complete!</b><span>You finished in {formatTime(seconds)}.</span></div><button onClick={() => setConfirmation({ kind: "new", level: difficulty })}>Play again</button></div>}
    <footer><span>© 2026 SUDOKU STUDIO</span><span>Made for the love of a good puzzle.</span><span>PHASE 01 · THE FOUNDATIONS</span></footer>
  </main>;
}
