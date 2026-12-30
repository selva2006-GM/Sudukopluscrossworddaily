import { useState } from "react";
import { BookOpen, Check, ChevronDown, ChevronRight, Lightbulb, Target } from "lucide-react";

const lessons = [
  { title: "The three rules", level: "START HERE", time: "2 min", summary: "Every row, column and 3×3 box must contain the digits 1 through 9 exactly once.", steps: ["A row cannot repeat a number.", "A column cannot repeat a number.", "A 3×3 box cannot repeat a number.", "A number is allowed in a cell only when all three rules remain true."] },
  { title: "Scan for a single", level: "BEGINNER", time: "3 min", summary: "A naked single is an empty cell with only one possible candidate left.", steps: ["Choose an empty cell.", "Check which digits already appear in its row, column and box.", "Remove those digits from 1–9.", "When one candidate remains, that number must go in the cell."] },
  { title: "Find a hidden single", level: "BEGINNER", time: "4 min", summary: "A hidden single is a digit that can fit in only one empty cell in a row, column or box.", steps: ["Pick one row, column or 3×3 box.", "Choose a digit that is missing from that group.", "Check every empty cell in the group.", "If only one cell can accept that digit, place it there."] },
  { title: "Use pencil marks", level: "PRACTICE", time: "3 min", summary: "Candidate notes keep possibilities visible while you work through a harder section.", steps: ["Write only candidates that obey the row, column and box rules.", "Update notes whenever a number is placed.", "Look for cells with one candidate.", "Avoid guessing; let the constraints do the work."] },
];

const quiz = [
  { question: "What is the rule for each 3×3 box?", answers: ["It may contain repeated numbers", "It must contain 1–9 exactly once", "It must contain only odd numbers"], correct: 1, explanation: "Each row, column and 3×3 box must contain every digit from 1 to 9 exactly once." },
  { question: "A cell has only one legal candidate. What is it?", answers: ["A naked single", "A hidden pair", "A guess"], correct: 0, explanation: "A naked single has just one candidate remaining in that cell, so it is forced." },
  { question: "When should pencil marks be updated?", answers: ["Only at the end", "After placing a number that changes candidates", "Never"], correct: 1, explanation: "Updating notes after placements keeps your candidate list accurate." },
];

export default function LearnView() {
  const [openLesson, setOpenLesson] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [checked, setChecked] = useState(false);
  const score = quiz.filter((item, index) => answers[index] === item.correct).length;

  return <section className="learn-view">
    <div className="feature-heading">
      <div><span className="section-kicker">THE SUDOKU NOTEBOOK</span><h2>Learn to see the pattern.</h2><p>Start with the rules, then build a calm, repeatable solving process. No guessing required.</p></div>
      <div className="feature-heading-icon"><BookOpen size={22}/></div>
    </div>
    <div className="learning-intro"><div className="learning-intro-icon"><Lightbulb size={20}/></div><div><b>A useful habit</b><p>Before placing a number, ask: “What rules make this cell possible?” Good Sudoku is careful elimination, one small step at a time.</p></div></div>
    <div className="learn-layout">
      <div className="lesson-list">
        <div className="learn-section-title"><span className="section-kicker">GUIDED LESSONS</span><span>4 short lessons</span></div>
        {lessons.map((lesson, index) => <article className={`lesson-card ${openLesson === index ? "open" : ""}`} key={lesson.title}>
          <button type="button" className="lesson-toggle" aria-expanded={openLesson === index} onClick={() => setOpenLesson(openLesson === index ? -1 : index)}>
            <span className="lesson-number">{String(index + 1).padStart(2, "0")}</span><span className="lesson-title-wrap"><small>{lesson.level} · {lesson.time}</small><b>{lesson.title}</b><span>{lesson.summary}</span></span>{openLesson === index ? <ChevronDown size={17}/> : <ChevronRight size={17}/>}
          </button>
          {openLesson === index && <ol className="lesson-steps">{lesson.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
        </article>)}
      </div>
      <aside className="learning-side">
        <div className="learning-side-icon"><Target size={20}/></div><span className="section-kicker">YOUR PRACTICE PATH</span><h3>One technique at a time.</h3><p>Read a lesson, try it on a puzzle, and return when you are ready for the next idea.</p>
        <div className="practice-order"><span><i>1</i> Understand the rule</span><span><i>2</i> Find a forced move</span><span><i>3</i> Check the whole group</span></div>
      </aside>
    </div>
    <section className="learn-quiz">
      <div className="learn-quiz-heading"><div><span className="section-kicker">QUICK CHECK</span><h3>Try three questions.</h3><p>See what stuck. You can change your answers and check again.</p></div><div className="quiz-mark"><Target size={20}/></div></div>
      {quiz.map((item, index) => <fieldset className="quiz-question" key={item.question}>
        <legend>{index + 1}. {item.question}</legend>
        {item.answers.map((answer, answerIndex) => <label className={checked && answerIndex === item.correct ? "correct" : checked && answers[index] === answerIndex ? "incorrect" : ""} key={answer}>
          <input type="radio" name={`quiz-${index}`} checked={answers[index] === answerIndex} onChange={() => { setAnswers((current) => ({ ...current, [index]: answerIndex })); setChecked(false); }}/>
          <span>{answer}</span>{checked && answerIndex === item.correct && <Check size={14}/>}
        </label>)}
        {checked && <p className="quiz-explanation">{item.explanation}</p>}
      </fieldset>)}
      <div className="quiz-footer"><button type="button" className="new-game-button" disabled={Object.keys(answers).length !== quiz.length} onClick={() => setChecked(true)}>Check answers</button>{checked && <b className="quiz-score">You scored {score} / {quiz.length}</b>}</div>
    </section>
  </section>;
}
