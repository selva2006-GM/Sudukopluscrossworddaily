import { useState } from "react";
import { BookOpen, Check, ChevronDown, ChevronRight, Lightbulb, Target, Trophy } from "lucide-react";

type Lesson = {
  title: string;
  tier: "Foundation" | "Intermediate" | "Expert";
  summary: string;
  steps: string[];
  tip: string;
};

const exercises = [
  { unit: "ROW", question: "Which number completes this row?", cells: [1,2,3,4,5,6,7,0,9], options: [6,8,9], answer: 8, explanation: "The row already contains 1, 2, 3, 4, 5, 6, 7 and 9. The only missing digit is 8." },
  { unit: "COLUMN", question: "Which number is missing from this column?", cells: [4,1,7,2,8,5,9,3,0], options: [4,6,8], answer: 6, explanation: "A column also needs every digit from 1 to 9 exactly once. Only 6 is missing." },
  { unit: "3 × 3 BOX", question: "What belongs in the empty cell of this box?", cells: [1,3,4,5,6,7,8,9,0], options: [1,2,5], answer: 2, explanation: "This 3×3 box has 1, 3, 4, 5, 6, 7, 8 and 9. The missing digit is 2." },
];

const lessons: Lesson[] = [
  { title: "Scan for a naked single", tier: "Foundation", summary: "One empty cell has exactly one legal candidate left.", steps: ["Choose an empty cell and list the digits already in its row.", "Remove digits already used in its column.", "Remove digits already used in its 3×3 box.", "If just one candidate remains, that digit is forced into the cell."], tip: "Start with cells that have many filled neighbours. They usually have fewer candidates to check." },
  { title: "Find a hidden single", tier: "Foundation", summary: "A digit can fit in only one empty cell of a row, column or box.", steps: ["Pick one unit: a row, a column or a 3×3 box.", "Choose a digit that is missing from that unit.", "Check every empty cell and test the digit against its other two units.", "If only one cell can accept it, place the digit there even if that cell has other candidates."], tip: "Scan one missing digit at a time across a whole box. Do not only inspect the candidate count of individual cells." },
  { title: "Use pencil marks properly", tier: "Foundation", summary: "Small candidate notes let you reason without guessing.", steps: ["Write only digits that obey the row, column and box rules.", "After every confirmed placement, remove that digit from affected peers.", "Look for a cell that drops to one candidate or a unit where a digit has one possible position.", "If a note becomes impossible, remove it immediately."], tip: "Pencil marks are a record of current possibilities, not guesses about what the solution might be." },
  { title: "Locked candidates: pointing and claiming", tier: "Intermediate", summary: "Use candidate alignment inside a box to eliminate digits elsewhere.", steps: ["Pointing: in one 3×3 box, find a digit whose candidates all lie in the same row or column.", "That digit cannot appear elsewhere in that row or column outside the box. Remove those candidates.", "Claiming: in one row or column, if every candidate for a digit lies inside one box, remove that digit from the other cells of that box.", "Recheck affected cells for new singles."], tip: "The key is all. Every possible position for that digit in the unit must be confined to the line or box." },
  { title: "Naked pairs and triples", tier: "Intermediate", summary: "A small group of cells can reserve a small group of candidates.", steps: ["In one row, column or box, find two cells whose candidates are exactly the same two digits, such as {2, 7}.", "Those two digits must occupy those two cells in some order.", "Remove 2 and 7 from every other candidate list in that unit.", "For a naked triple, three cells must collectively contain exactly three candidates; remove those three digits from the other cells."], tip: "A pair is exact: {2,7} and {2,7}. A cell with {2,7,9} does not form that naked pair." },
  { title: "Hidden pairs", tier: "Intermediate", summary: "Two digits can be restricted to the same two cells even when those cells show extra candidates.", steps: ["Look inside a single row, column or box.", "Find two digits that can appear in only the same two cells in that unit.", "Those two cells must contain the pair, in either order.", "Remove every other candidate from those two cells."], tip: "Naked pairs focus on cells. Hidden pairs focus on digits. Both reduce candidate lists." },
  { title: "X-Wing", tier: "Expert", summary: "Four candidate positions form the corners of a rectangle.", steps: ["Choose one candidate digit and scan rows for exactly two possible columns.", "Find two rows with the same pair of candidate columns.", "The digit must occupy opposite corners of that rectangle, one in each row.", "Remove that candidate from the same two columns in every other row."], tip: "The pattern works in reverse too: start with columns and eliminate from the matching rows." },
  { title: "Swordfish", tier: "Expert", summary: "A three-row, three-column version of the X-Wing pattern.", steps: ["Choose a candidate digit and inspect three rows where it appears in two or three positions per row.", "Across those three rows, all candidate positions must fit within the same three columns.", "The digit must occupy those columns within the selected rows.", "Remove the candidate from those three columns in all other rows."], tip: "The candidate positions across the three base rows must be restricted to exactly three cover columns." },
  { title: "XY-Wing", tier: "Expert", summary: "A three-cell candidate pattern removes one shared candidate from common peers.", steps: ["Find a pivot cell with exactly two candidates, such as {X,Y}.", "Find one peer wing with {X,Z} and another peer wing with {Y,Z}; each wing must see the pivot.", "The two wings must share at least one common peer cell.", "That common peer cannot be Z, so remove Z from its candidate list."], tip: "The pivot and both wings must each have exactly two candidates. Only cells that see both wings receive the elimination." },
];

export default function LearnView() {
  const [phase, setPhase] = useState<"rules" | "test" | "results" | "lessons">("rules");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [selectedAnswer, setSelectedAnswer] = useState<number | null>(null);
  const [answerChecked, setAnswerChecked] = useState(false);
  const [score, setScore] = useState(0);
  const [openLesson, setOpenLesson] = useState(0);
  const [learnedLessons, setLearnedLessons] = useState<string[]>([]);
  const currentQuestion = exercises[questionIndex]!;
  const currentIsCorrect = selectedAnswer === currentQuestion.answer;

  function checkAnswer() {
    if (selectedAnswer === null || answerChecked) return;
    if (currentIsCorrect) setScore((value) => value + 1);
    setAnswerChecked(true);
  }
  function nextQuestion() {
    if (questionIndex === exercises.length - 1) { setPhase("results"); return; }
    setQuestionIndex((value) => value + 1);
    setSelectedAnswer(null);
    setAnswerChecked(false);
  }
  function retryTest() {
    setQuestionIndex(0);
    setSelectedAnswer(null);
    setAnswerChecked(false);
    setScore(0);
    setPhase("test");
  }

  function renderLesson(lesson: Lesson) {
    const index = lessons.indexOf(lesson);
    const open = openLesson === index;
    return <article className={`lesson-card ${open ? "open" : ""}`} key={lesson.title}>
      <button type="button" className="lesson-toggle" aria-expanded={open} onClick={() => setOpenLesson(open ? -1 : index)}>
        <span className="lesson-number">{String(index + 1).padStart(2, "0")}</span>
        <span className="lesson-title-wrap"><small>{lesson.tier.toUpperCase()}</small><b>{lesson.title}</b><span>{lesson.summary}</span></span>
        {open ? <ChevronDown size={17}/> : <ChevronRight size={17}/>}
      </button>
      {open && <div className="lesson-detail">
        <ol className="lesson-steps">{lesson.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <p className="lesson-tip"><Lightbulb size={14}/><span><b>Tip:</b> {lesson.tip}</span></p>
        <button type="button" className="lesson-understood" onClick={() => setLearnedLessons((current) => current.includes(lesson.title) ? current.filter((title) => title !== lesson.title) : [...current, lesson.title])}>
          {learnedLessons.includes(lesson.title) ? <><Check size={13}/> Understood</> : "Mark as understood"}
        </button>
      </div>}
    </article>;
  }

  return <section className="learn-view">
    <div className="feature-heading">
      <div><span className="section-kicker">THE SUDOKU CLASSROOM</span><h2>Learn the logic, one step at a time.</h2><p>Understand the rules first. Test your eye. Then move from beginner patterns to expert eliminations.</p></div>
      <div className="feature-heading-icon"><BookOpen size={22}/></div>
    </div>

    <div className="learning-roadmap">
      <span className={phase === "rules" || phase === "test" || phase === "results" ? "active" : "done"}><i>1</i> Basic rules</span>
      <span className={phase === "test" || phase === "results" ? "active" : phase === "lessons" ? "done" : ""}><i>2</i> Mini test</span>
      <span className={phase === "lessons" ? "active" : ""}><i>3</i> Techniques and tips</span>
    </div>

    {phase === "rules" && <>
      <div className="learning-intro"><div className="learning-intro-icon"><Lightbulb size={20}/></div><div><b>First principle: place, do not guess.</b><p>Every Sudoku solution follows three simple constraints. A number can go into a cell only when it does not break any of them.</p></div></div>
      <div className="basic-rule-grid">
        <article><span className="rule-number">01</span><h3>Row</h3><p>Each horizontal row must contain 1 through 9 exactly once.</p><div className="rule-example"><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span><span className="missing">?</span><span>9</span></div></article>
        <article><span className="rule-number">02</span><h3>Column</h3><p>Each vertical column must contain every digit from 1 to 9 exactly once.</p><div className="rule-example"><span>4</span><span>1</span><span>7</span><span>2</span><span>8</span><span>5</span><span>9</span><span>3</span><span className="missing">?</span></div></article>
        <article><span className="rule-number">03</span><h3>3×3 box</h3><p>Each outlined 3×3 region must also contain 1 through 9 exactly once.</p><div className="rule-example box-example">{[1,3,4,5,6,7,8,9,0].map((value,index)=><span className={value===0?"missing":""} key={index}>{value||"?"}</span>)}</div></article>
      </div>
      <div className="learning-rule-summary"><Check size={16}/><span>A legal placement must satisfy all three rules at the same time. The answer is never allowed to repeat in its row, column or box.</span></div>
      <button type="button" className="new-game-button learning-primary" onClick={() => setPhase("test")}>I understand — take the mini test <ChevronRight size={15}/></button>
    </>}

    {phase === "test" && <section className="learning-test-card">
      <div className="learning-test-top"><div><span className="section-kicker">BASIC SKILLS CHECK</span><h3>Question {questionIndex + 1} of {exercises.length}</h3></div><span className="learning-test-unit">{currentQuestion.unit}</span></div>
      <div className="learning-test-progress"><span style={{ width: `${((questionIndex + (answerChecked ? 1 : 0)) / exercises.length) * 100}%` }}/></div>
      <h4>{currentQuestion.question}</h4>
      <div className={currentQuestion.unit === "COLUMN" ? "learning-example-grid column-example" : currentQuestion.unit === "3 × 3 BOX" ? "learning-example-grid box-example" : "learning-example-grid"}>
        {currentQuestion.cells.map((value,index)=><span className={value===0?"missing":""} key={index}>{value||"?"}</span>)}
      </div>
      <div className="learning-answer-options">
        {currentQuestion.options.map((value) => <button type="button" key={value} disabled={answerChecked} className={answerChecked && value===currentQuestion.answer ? "correct" : answerChecked && value===selectedAnswer ? "incorrect" : selectedAnswer===value ? "selected" : ""} onClick={() => setSelectedAnswer(value)}>{value}{answerChecked && value===currentQuestion.answer && <Check size={15}/>}</button>)}
      </div>
      {answerChecked && <div className={currentIsCorrect ? "learning-feedback correct" : "learning-feedback incorrect"}><b>{currentIsCorrect ? "Correct!" : `Not quite — the answer is ${currentQuestion.answer}.`}</b><span>{currentQuestion.explanation}</span></div>}
      <div className="learning-test-actions"><span>{questionIndex + 1} / {exercises.length}</span>
        {!answerChecked
          ? <button type="button" className="new-game-button" disabled={selectedAnswer===null} onClick={checkAnswer}>Check answer</button>
          : <button type="button" className="new-game-button" onClick={nextQuestion}>{questionIndex===exercises.length-1?"See my result":"Next question"} <ChevronRight size={14}/></button>}
      </div>
    </section>}

    {phase === "results" && <section className="learning-results">
      <div className="learning-results-icon"><Trophy size={24}/></div><span className="section-kicker">BASIC RULES CHECK COMPLETE</span><h3>You scored {score} / {exercises.length}.</h3>
      <p>{score===3 ? "Excellent. You have the foundation needed to start learning solving techniques." : "Good start. Review the three rules, then try again. A careful solver builds on a strong foundation."}</p>
      <div className="learning-results-actions"><button type="button" className="reset-button" onClick={retryTest}>Try again</button>
        {score===3 && <button type="button" className="new-game-button" onClick={() => setPhase("lessons")}>Unlock solving lessons <ChevronRight size={14}/></button>}
      </div>
    </section>}

    {phase === "lessons" && <>
      <div className="learning-intro"><div className="learning-intro-icon"><Target size={20}/></div><div><b>Now learn how to find the next move.</b><p>Start with forced placements, then learn candidate patterns. Expert methods are powerful, but they only work when every candidate has been checked carefully.</p></div></div>
      <div className="lesson-library-heading"><div><span className="section-kicker">LESSON LIBRARY</span><h3>From first moves to expert patterns</h3></div><span>{learnedLessons.length} / {lessons.length} understood</span></div>
      <div className="lesson-tier-heading">FOUNDATION</div><div className="lesson-list">{lessons.filter((lesson) => lesson.tier === "Foundation").map(renderLesson)}</div>
      <div className="lesson-tier-heading intermediate">INTERMEDIATE</div><div className="lesson-list">{lessons.filter((lesson) => lesson.tier === "Intermediate").map(renderLesson)}</div>
      <div className="lesson-tier-heading expert">EXPERT METHODS</div><div className="lesson-list">{lessons.filter((lesson) => lesson.tier === "Expert").map(renderLesson)}</div>
      <button type="button" className="reset-button learning-back" onClick={() => setPhase("rules")}>Back to the three basic rules</button>
    </>}
  </section>;
}
