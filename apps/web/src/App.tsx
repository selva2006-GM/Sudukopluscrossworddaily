import { useEffect, useMemo, useState } from "react";
import { RotateCcw, Undo2, Redo2, Pencil, Eraser, Pause, Play, Lightbulb, Sparkles, Trophy, Flame, Settings2, ChevronDown, Check, X } from "lucide-react";
import { cloneGrid, generatePuzzle, getConflicts, isComplete, type Difficulty, type Grid } from "../../../packages/sudoku/src/index";

type Notes = Record<string, number[]>;
type Snapshot = { grid: Grid; notes: Notes };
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
  const [mistakes, setMistakes] = useState(0);
  const [showMistakes, setShowMistakes] = useState(true);
  const [message, setMessage] = useState("A little focus goes a long way.");
  const [showSettings, setShowSettings] = useState(false);\n  const [confirmation, setConfirmation] = useState<null | { kind: "restart" } | { kind: "new"; level: Difficulty }>(null);

  const conflicts = useMemo(() => getConflicts(grid), [grid]);
  const complete = useMemo(() => isComplete(grid), [grid]);
  const fixed = useMemo(() => puzzle.map((row) => row.map((v) => v !== 0)), [puzzle]);
  const selectedValue = selected ? grid[selected[0]]?.[selected[1]] ?? 0 : 0;

  useEffect(() => {
    if (paused || complete) return;
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [paused, complete]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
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
  function newGame(level = difficulty) {
    const generated = generatePuzzle(level);
    setDifficulty(level); setPuzzle(cloneGrid(generated.puzzle)); setSolution(cloneGrid(generated.solution));
    setGrid(cloneGrid(generated.puzzle)); setNotes({}); setHistory([]); setFuture([]);
    setSeconds(0); setMistakes(0); setPaused(false); setSelected([0, 0]); setMessage("A fresh grid. Make it yours.");
  }
  function resetGame() {
    setGrid(cloneGrid(puzzle)); setNotes({}); setHistory([]); setFuture([]); setSeconds(0); setMistakes(0); setPaused(false); setMessage("Back to a clean slate.");
  }
  function hint() {
    if (!selected || paused || complete) return;
    const [row, col] = selected;
    if (fixed[row]?.[col] || grid[row]?.[col]) { setMessage("Choose an empty cell for a hint."); return; }
    remember(); const next = cloneGrid(grid); next[row]![col] = solution[row]![col]!; setGrid(next);
    setNotes((old) => { const copy = { ...old }; delete copy[keyOf(row, col)]; return copy; });
    setMessage("A little nudge in the right direction.");
  }
  const formatTime = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const filled = grid.flat().filter(Boolean).length;
  const progress = Math.round((filled / 81) * 100);

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#home" aria-label="Sudoku Studio home"><span className="brand-mark"><span/><span/><span/><span/></span><span>SUDOKU <b>STUDIO</b></span></a>
      <nav className="top-nav"><a className="active" href="#play">Play</a><a href="#daily" onClick={(e) => { e.preventDefault(); setMessage("Daily challenges are coming in Phase 4."); }}>Daily</a><a href="#community" onClick={(e) => { e.preventDefault(); setMessage("The community puzzle library is coming soon."); }}>Community</a></nav>
      <div className="top-actions"><button className="icon-button settings-button" onClick={() => setShowSettings((v) => !v)} aria-label="Settings"><Settings2 size={18}/></button><button className="profile-chip" onClick={() => setMessage("Profiles arrive in Phase 2.")}><span className="avatar">S</span><span>Guest</span><ChevronDown size={14}/></button></div>
    </header>

    <section className="hero"><div><div className="eyebrow"><Sparkles size={13}/> A QUIETER KIND OF COMPETITION</div><h1>Make room for<br/><em>one more</em> thought.</h1><p>Find your rhythm, one square at a time.</p></div><div className="hero-stamp"><span>THE DAILY<br/>RITUAL</span><div className="stamp-grid">{Array.from({length:9},(_,i)=><i key={i} className={i===4||i===0||i===8?"filled":""}/>)}</div></div></section>

    <section className="game-layout" id="play">
      <div className="board-column">
        <div className="board-heading"><div><span className="section-kicker">YOUR PUZZLE</span><h2>{difficulty.charAt(0).toUpperCase() + difficulty.slice(1)} puzzle</h2></div><div className="difficulty-wrap"><span className={`difficulty-dot ${difficulty}`}/><select aria-label="Difficulty" value={difficulty} onChange={(e) => setConfirmation({ kind: "new", level: e.target.value as Difficulty })}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option><option value="expert">Expert</option></select><ChevronDown size={14}/></div></div>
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
          {paused && <div className="pause-overlay"><div><Pause size={25}/><b>Take a breath.</b><span>Your puzzle is paused.</span><button onClick={() => setPaused(false)}>Resume puzzle</button></div></div>}
        </div>
        <div className="board-footer"><span><span className="legend-dot given-dot"/> Given</span><span><span className="legend-dot selected-dot"/> Selected</span><span><span className="legend-dot conflict-dot"/> Conflict</span><span className="keyboard-hint">Keyboard ready <kbd>1–9</kbd></span></div>
      </div>

      <aside className="side-panel">
        <div className="timer-card"><div className="timer-top"><span className="section-kicker">TIME ELAPSED</span><span className="live-indicator"><i/> IN SESSION</span></div><div className="timer-value">{formatTime(seconds)}<span>min</span></div><div className="timer-bottom"><span>Keep a steady pace.</span><button className="text-button" onClick={() => setPaused((v) => !v)}>{paused?<Play size={14}/>:<Pause size={14}/>} {paused?"Resume":"Pause"}</button></div></div>
        <div className="progress-card"><div className="progress-heading"><span className="section-kicker">PUZZLE PROGRESS</span><b>{progress}%</b></div><div className="progress-track"><span style={{width:`${progress}%`}}/></div><div className="progress-meta"><span>{filled} of 81 filled</span><span>{81-filled} remaining</span></div></div>
        <div className="number-card"><div className="number-heading"><div><span className="section-kicker">YOUR NEXT MOVE</span><h3>Choose a number</h3></div><button className={`note-toggle ${noteMode?"active":""}`} onClick={() => setNoteMode((v) => !v)}><Pencil size={14}/> Notes</button></div><div className="number-pad">{Array.from({length:9},(_,i)=>i+1).map((n)=>{const count=grid.flat().filter(v=>v===n).length;return <button key={n} disabled={paused||complete} className={selectedValue===n?"chosen":""} onClick={()=>enterNumber(n)}><b>{n}</b><small>{9-count} left</small></button>;})}</div><div className="tool-row"><button onClick={erase} disabled={paused}><Eraser size={15}/> Erase</button><button onClick={undo} disabled={!history.length}><Undo2 size={15}/> Undo</button><button onClick={redo} disabled={!future.length}><Redo2 size={15}/> Redo</button></div></div>
        <div className="actions-card"><button className="hint-button" onClick={hint} disabled={paused||complete}><Lightbulb size={16}/> Get a hint <span>1 cell</span></button><button className="reset-button" onClick={() => setConfirmation({ kind: "restart" })}><RotateCcw size={15}/> Restart puzzle</button><button className="new-game-button" onClick={() => setConfirmation({ kind: "new", level: difficulty })}><Sparkles size={15}/> New puzzle</button></div>
      </aside>
    </section>

    <section className="bottom-strip"><div className="quote"><span className="quote-mark">“</span><span>{message}</span></div><div className="stats"><div><Flame size={16}/><span><b>{mistakes}</b><small>mistakes</small></span></div><div><Trophy size={16}/><span><b>{history.length}</b><small>moves undone</small></span></div><div><Check size={16}/><span><b>{complete?"Complete":"In progress"}</b><small>your status</small></span></div></div></section>
    {confirmation && <div className="confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmation(null); }}><section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><div className="confirm-icon">{confirmation.kind === "restart" ? <RotateCcw size={19}/> : <Sparkles size={19}/>}</div><span className="section-kicker">ONE MOMENT</span><h3 id="confirm-title">{confirmation.kind === "restart" ? "Restart this puzzle?" : "Start a new puzzle?"}</h3><p>{confirmation.kind === "restart" ? "Your entries, notes and timer will be cleared. The original puzzle will stay the same." : `Your current progress will be replaced by a fresh ${confirmation.level} puzzle.`}</p><div className="confirm-actions"><button className="confirm-cancel" onClick={() => setConfirmation(null)}>Cancel</button><button className="confirm-accept" onClick={() => { if (confirmation.kind === "restart") resetGame(); else newGame(confirmation.level); setConfirmation(null); }}>Confirm</button></div></section></div>}
    {showSettings && <div className="settings-popover"><div><b>Game preferences</b><button onClick={() => setShowSettings(false)} aria-label="Close settings"><X size={15}/></button></div><label><input type="checkbox" checked={showMistakes} onChange={(e)=>setShowMistakes(e.target.checked)}/> Highlight conflicts</label><p>More settings and custom themes will arrive in the customization phase.</p></div>}
    {complete && <div className="completion-toast"><span className="completion-icon"><Trophy size={20}/></span><div><b>Puzzle complete!</b><span>You finished in {formatTime(seconds)}.</span></div><button onClick={() => setConfirmation({ kind: "new", level: difficulty })}>Play again</button></div>}
    <footer><span>© 2026 SUDOKU STUDIO</span><span>Made for the love of a good puzzle.</span><span>PHASE 01 · THE FOUNDATIONS</span></footer>
  </main>;
}
