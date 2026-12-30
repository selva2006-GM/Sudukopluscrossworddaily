# SUDOKU STUDIO

A community-driven Sudoku platform with a date-seeded Daily Challenge and a public puzzle library.

## Requirements
- Node.js 20+
- npm 10+
- A Neon PostgreSQL database to enable Community publishing and storage

## Run locally
1. Install dependencies from the repository root:
   ```bash
   npm install
   ```
2. Configure the API:
   ```bash
   cp apps/api/.env.example apps/api/.env
   ```
   Edit `apps/api/.env` and set `DATABASE_URL` to the pooled connection string from your Neon project.
   To enable email verification and password recovery, also set `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `APP_URL`.
3. Start the web app and API:
   ```bash
   npm run dev
   ```

- Web app: http://localhost:5173
- API: http://localhost:4000
- API health check: http://localhost:4000/api/health

The API creates the `community_puzzles` table automatically the first time it connects. You do not need to run a manual SQL migration.

## Environment variables
API variables belong in `apps/api/.env`:
- `DATABASE_URL`: Neon pooled PostgreSQL connection string. Keep this secret; never add it to the frontend or commit it.
- `PORT`: API port (defaults to 4000).
- `CLIENT_ORIGIN`: allowed web origin (defaults to http://localhost:5173).
- `RESEND_API_KEY`: Resend Sending access API key used only by the API server.
- `RESEND_FROM_EMAIL`: sender address on a domain verified in Resend, e.g. `Sudoku Studio <auth@example.com>`.
- `APP_URL`: absolute URL of the web app; verification and password-reset links return here (defaults to http://localhost:5173).
- `COOKIE_SAME_SITE`: `lax` for local or same-site deployments; set to `none` only when the frontend/API are cross-site and both are served over HTTPS.

For deployment, configure `DATABASE_URL` and `CLIENT_ORIGIN` in the API host's environment settings. Set `VITE_API_URL` to the deployed API origin in the web build environment.

## Accounts and email
- Register and sign in with an email address and password.
- Email verification is required before login and Community publishing.
- Password reset links are single-use and expire after one hour; verification links expire after 24 hours.
- Passwords are hashed with Node.js scrypt. Session tokens and action tokens are stored as SHA-256 hashes in Neon.
- Resend sends verification and password-reset emails. Use a Resend Sending access API key and a sender address on a domain verified in Resend.
- Guests can still play and browse the Community library; a verified account is required to publish a puzzle.

## Phase 2 features
- Daily Challenge: all players receive the same medium puzzle for the same UTC calendar date.
- Community library: browse public submissions, play a shared grid, and count launches.
- The API validates the solution and verifies that each published puzzle has exactly one solution before saving it.

## Phase 3 features
- Puzzle selection: start a generated Easy, Medium, Hard, or Expert puzzle, open the Daily Challenge, or launch a puzzle from the Community library.
- Learning studio: guided lessons covering Sudoku rules, naked singles, hidden singles, pencil marks, and a short knowledge check.
- Leaderboard: completed solves from signed-in, email-verified accounts are saved in Neon. The public board displays each player's best submitted time per difficulty, with fewer mistakes used as the tie-breaker.
- Leaderboard results are intended for friendly progress tracking. Solve times and mistake counts are submitted by the browser and are not a tamper-proof competitive ranking system.

API routes:
- `GET /api/leaderboard` — public leaderboard; accepts an optional `difficulty` filter.
- `POST /api/leaderboard/scores` — save a completed result for the signed-in account.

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
│   └── api/                 # Express + TypeScript + Neon PostgreSQL
├── packages/
│   └── sudoku/              # Framework-independent Sudoku engine
└── README.md
```

OCR ingestion with OpenCV + Tesseract remains a later phase.

## Custom puzzles and image scanning

The Community page supports:
- Manual 9×9 clue entry with live duplicate checks across rows, columns, and 3×3 boxes.
- Sudoku image scanning through the Python OCR service (OpenCV + Tesseract).
- Editable OCR results with low-confidence digits highlighted for review.
- A copyable nine-line puzzle text format where `0` represents an empty cell.
- A unique-solution check before a custom puzzle can be published.

Start the OCR service separately from the repository root:

```bash
python3 -m venv .venv-ocr
source .venv-ocr/bin/activate
sudo apt install -y tesseract-ocr
pip install -r apps/ocr/requirements.txt
cd apps/ocr/src
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Keep the OCR process running while scanning images in the web app. See [apps/ocr/README.md](apps/ocr/README.md) for setup and image guidance. The frontend defaults to `http://localhost:8000`; set `VITE_OCR_API_URL` in `apps/web/.env` to use another OCR server.
