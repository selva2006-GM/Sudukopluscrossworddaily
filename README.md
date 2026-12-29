# SUDOKU STUDIO

A community-driven Sudoku platform. This starter contains the Phase 1 Sudoku engine, a warm React interface, and an Express API shell.

## Requirements
- Node.js 20+
- npm 10+

## Run locally
```bash
npm install
npm run dev
```
- Web app: http://localhost:5173
- API health check: http://localhost:4000/api/health

## Useful commands
```bash
npm run typecheck
npm run build
```

## Project structure
```text
sudoku-studio/
├── apps/
│   ├── web/                 # React + Vite + TypeScript
│   └── api/                 # Express + TypeScript
├── packages/
│   └── sudoku/              # Framework-independent Sudoku engine
├── .env.example
└── package.json
```

## Phase 1 notes
- The board supports keyboard and on-screen number entry, notes, undo/redo, pause, timer, conflict highlighting, and puzzle reset.
- The engine validates completed grids and counts solutions (up to a supplied limit) to check uniqueness.
- The generator creates a complete valid solution and removes clues while preserving a unique solution. Difficulty is currently an approximate clue-count target; a later phase can add technique-based difficulty rating.
- The API is a starter shell. Neon connection, accounts, publishing, and leaderboards are intentionally deferred.

## Next steps
1. Add automated tests for the engine.
2. Add Neon schema and migrations.
3. Add authentication and public puzzle publishing.
4. Add OCR ingestion with OpenCV + Tesseract.
