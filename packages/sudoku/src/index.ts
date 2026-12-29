export type Difficulty = "easy" | "medium" | "hard" | "expert";
export type Grid = number[][];
export type GeneratedPuzzle = { puzzle: Grid; solution: Grid };

export function cloneGrid(grid: Grid): Grid {
  return grid.map((row) => [...row]);
}

export function createEmptyGrid(): Grid {
  return Array.from({ length: 9 }, () => Array(9).fill(0) as number[]);
}

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function createSolvedGrid(): Grid {
  const bands = shuffled([0, 1, 2]);
  const stacks = shuffled([0, 1, 2]);
  const rows = bands.flatMap((band) => shuffled([0, 1, 2]).map((offset) => band * 3 + offset));
  const cols = stacks.flatMap((stack) => shuffled([0, 1, 2]).map((offset) => stack * 3 + offset));
  const digits = shuffled([1, 2, 3, 4, 5, 6, 7, 8, 9]);

  return rows.map((row) =>
    cols.map((col) => digits[(row * 3 + Math.floor(row / 3) + col) % 9]!)
  );
}

function isSafe(grid: Grid, row: number, col: number, value: number): boolean {
  for (let i = 0; i < 9; i++) {
    if (grid[row]?.[i] === value || grid[i]?.[col] === value) return false;
  }
  const boxRow = Math.floor(row / 3) * 3;
  const boxCol = Math.floor(col / 3) * 3;
  for (let r = boxRow; r < boxRow + 3; r++) {
    for (let c = boxCol; c < boxCol + 3; c++) {
      if (grid[r]?.[c] === value) return false;
    }
  }
  return true;
}

export function countSolutions(input: Grid, limit = 2): number {
  const grid = cloneGrid(input);
  let count = 0;

  function solve(): void {
    if (count >= limit) return;

    let bestRow = -1;
    let bestCol = -1;
    let bestCandidates: number[] | null = null;

    for (let row = 0; row < 9; row++) {
      for (let col = 0; col < 9; col++) {
        if (grid[row]?.[col] !== 0) continue;
        const candidates = [1, 2, 3, 4, 5, 6, 7, 8, 9]
          .filter((value) => isSafe(grid, row, col, value));
        if (candidates.length === 0) return;

        if (bestCandidates === null || candidates.length < bestCandidates.length) {
          bestRow = row;
          bestCol = col;
          bestCandidates = candidates;
        }
        if (bestCandidates.length === 1) break;
      }
      if (bestCandidates?.length === 1) break;
    }

    if (bestCandidates === null) {
      count++;
      return;
    }

    for (const value of bestCandidates) {
      grid[bestRow]![bestCol] = value;
      solve();
      grid[bestRow]![bestCol] = 0;
      if (count >= limit) return;
    }
  }

  solve();
  return count;
}

export function generatePuzzle(difficulty: Difficulty = "easy"): GeneratedPuzzle {
  const solution = createSolvedGrid();
  const puzzle = cloneGrid(solution);
  const targetClues: Record<Difficulty, number> = {
    easy: 38,
    medium: 32,
    hard: 27,
    expert: 23,
  };

  let clues = 81;
  for (const index of shuffled(Array.from({ length: 81 }, (_, i) => i))) {
    if (clues <= targetClues[difficulty]) break;

    const row = Math.floor(index / 9);
    const col = index % 9;
    const original = puzzle[row]![col]!;
    puzzle[row]![col] = 0;

    if (countSolutions(puzzle, 2) === 1) clues--;
    else puzzle[row]![col] = original;
  }

  return { puzzle, solution };
}

export function getConflicts(grid: Grid): Set<string> {
  const conflicts = new Set<string>();

  function addDuplicates(cells: [number, number][]) {
    const seen = new Map<number, [number, number][]>();
    for (const [row, col] of cells) {
      const value = grid[row]?.[col] ?? 0;
      if (!value) continue;
      seen.set(value, [...(seen.get(value) ?? []), [row, col]]);
    }
    for (const positions of seen.values()) {
      if (positions.length > 1) {
        for (const [row, col] of positions) conflicts.add(`${row}-${col}`);
      }
    }
  }

  for (let index = 0; index < 9; index++) {
    addDuplicates(Array.from({ length: 9 }, (_, col): [number, number] => [index, col]));
    addDuplicates(Array.from({ length: 9 }, (_, row): [number, number] => [row, index]));
  }

  for (let boxRow = 0; boxRow < 3; boxRow++) {
    for (let boxCol = 0; boxCol < 3; boxCol++) {
      const cells: [number, number][] = [];
      for (let row = boxRow * 3; row < boxRow * 3 + 3; row++) {
        for (let col = boxCol * 3; col < boxCol * 3 + 3; col++) {
          cells.push([row, col]);
        }
      }
      addDuplicates(cells);
    }
  }

  return conflicts;
}

export function isComplete(grid: Grid): boolean {
  return grid.length === 9 &&
    grid.every((row) => row.length === 9 && row.every((value) => value >= 1 && value <= 9)) &&
    getConflicts(grid).size === 0;
}
