import { ArrowRight, BookOpen, CalendarDays, Play, Sparkles, Users } from "lucide-react";
import type { Difficulty, Grid } from "../../../packages/sudoku/src/index";

type CommunityPuzzle = {
  id: string | number;
  title: string;
  author: string;
  difficulty: Difficulty;
  category: string;
  puzzle: Grid;
  solution: Grid;
  plays: number;
  solves: number;
  likes: number;
  liked_by_me: boolean;
  note: string;
  created_at: string;
};

type Props = {
  communityPuzzles: CommunityPuzzle[];
  onChooseDifficulty: (difficulty: Difficulty) => void;
  onStartDaily: () => void;
  onPlayCommunity: (puzzle: CommunityPuzzle) => void;
  onOpenCommunity: () => void;
  onOpenLearning: () => void;
};

const levels: { level: Difficulty; label: string; description: string; clues: string; tone: string }[] = [
  { level: "easy", label: "Easy", description: "Build confidence with plenty of starting clues.", clues: "Great for a first puzzle", tone: "sage" },
  { level: "medium", label: "Medium", description: "A balanced challenge that rewards careful scanning.", clues: "A steady everyday challenge", tone: "sand" },
  { level: "hard", label: "Hard", description: "Use notes and candidate elimination to make progress.", clues: "For focused solvers", tone: "clay" },
  { level: "expert", label: "Expert", description: "A demanding grid for patient, experienced players.", clues: "Take your time", tone: "plum" },
];

export default function PuzzleSelectView({ communityPuzzles, onChooseDifficulty, onStartDaily, onPlayCommunity, onOpenCommunity, onOpenLearning }: Props) {
  return <section className="puzzle-select-view">
    <div className="feature-heading">
      <div><span className="section-kicker">CHOOSE YOUR NEXT GRID</span><h2>Every good solve begins with a choice.</h2><p>Start a fresh puzzle at the level that suits your mood, learn a technique, or continue with a grid shared by another player.</p></div>
      <div className="feature-heading-icon"><Sparkles size={22}/></div>
    </div>

    <div className="difficulty-cards">
      {levels.map((item) => <article className={`difficulty-card ${item.tone}`} key={item.level}>
        <div className="difficulty-card-top"><span className={`difficulty-pill ${item.level}`}>{item.label}</span><span className="difficulty-card-mark">{item.level === "easy" ? "01" : item.level === "medium" ? "02" : item.level === "hard" ? "03" : "04"}</span></div>
        <h3>{item.label} puzzle</h3><p>{item.description}</p>
        <div className="difficulty-card-bottom"><small>{item.clues}</small><button type="button" onClick={() => onChooseDifficulty(item.level)}>Play {item.label.toLowerCase()} <ArrowRight size={14}/></button></div>
      </article>)}
    </div>

    <div className="select-shortcuts">
      <article className="select-shortcut daily-shortcut"><div className="shortcut-icon"><CalendarDays size={19}/></div><div><span className="section-kicker">ONE SHARED GRID EACH DAY</span><h3>Today's challenge</h3><p>Compare your performance on the same daily puzzle as everyone else.</p></div><button type="button" onClick={onStartDaily}>Open daily puzzle <ArrowRight size={14}/></button></article>
      <article className="select-shortcut learn-shortcut"><div className="shortcut-icon"><BookOpen size={19}/></div><div><span className="section-kicker">BUILD YOUR SOLVING SKILLS</span><h3>Learn Sudoku properly</h3><p>Start with the three rules, take a quick test, then unlock the technique library.</p></div><button type="button" onClick={onOpenLearning}>Start learning <ArrowRight size={14}/></button></article>
    </div>

    <div className="select-community-heading"><div><span className="section-kicker">FROM THE COMMUNITY</span><h3>Popular puzzles from other players.</h3></div><button type="button" className="text-button" onClick={onOpenCommunity}>View library <ArrowRight size={14}/></button></div>
    {communityPuzzles.length ? <div className="select-community-list">
      {communityPuzzles.slice(0, 4).map((item) => <article className="select-community-item" key={item.id}>
        <div className="mini-puzzle-mark"><span/><span/><span/><span/><span/><span/><span/><span/><span/></div>
        <div className="select-community-copy"><b>{item.title}</b><span>{item.category} · By {item.author}</span><small>{item.plays} played · {item.solves} solved · {item.likes} likes</small></div>
        <span className={`difficulty-pill ${item.difficulty}`}>{item.difficulty}</span>
        <button type="button" aria-label={`Play ${item.title}`} onClick={() => onPlayCommunity(item)}><Play size={14}/></button>
      </article>)}
    </div> : <div className="select-community-empty"><Users size={18}/><span>No shared puzzles yet. Be the first to publish one in Community.</span><button type="button" onClick={onOpenCommunity}>Open Community</button></div>}
  </section>;
}
