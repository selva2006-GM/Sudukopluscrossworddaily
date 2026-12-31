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

The API creates and upgrades the Community, account, like, solve, and leaderboard tables automatically when it connects. The migration adds new columns, fingerprints existing puzzle grids, merges duplicate puzzle counters into the oldest copy, and prevents the same grid from being shared again. You do not need to run a manual SQL migration.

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

## Gameplay, community and learning

- Daily Challenge: all players receive the same medium puzzle for the same UTC calendar date.
- Puzzle selection: start a generated Easy, Medium, Hard, or Expert puzzle, open the Daily Challenge, or launch a puzzle from the Community library.
- Community publishing: add a title and an optional 500-character note. The API validates the solution and requires exactly one solution before saving.
- Automatic category: every published grid is assigned a category from its clue count: Warm-up (40+), Beginner (34–39), Classic (29–33), Advanced (25–28), or Expert challenge (fewer than 25).
- Duplicate protection: a SHA-256 fingerprint of the normalized 9×9 clue grid prevents the same puzzle from being published under a different title. Existing duplicate rows are consolidated during the schema upgrade.
- Community engagement: signed-in verified accounts can like or unlike each puzzle. Each account can contribute one like and one counted solve per puzzle. Launches, distinct verified-account solves, and likes are displayed separately.
- External sharing: every public Community puzzle has a Share action. Supported browsers open the native share sheet; otherwise the app copies a direct link. Opening the link loads that exact puzzle in Sudoku Studio.
- Learning studio: the path begins with the row, column and 3×3 box rules, then gives a three-question interactive test. Passing all three unlocks lessons for naked singles, hidden singles, pencil marks, locked candidates, pairs, X-Wing, Swordfish and XY-Wing.

## 1v1 Sudoku matches

- Open **1 vs 1** and choose **Find an opponent**. Matchmaking pairs players using their current Match Ratings and creates one medium puzzle shared by both boards.
- The first player to submit a complete, valid solution is recorded as the winner. That player sees the win immediately. The other player's API response intentionally hides the opponent's finished state and winner until they submit their own completed grid.
- Each match has a private chat room. Messages are stored in Neon and refreshed while the match is open.
- Players can enter digits with the number buttons or keyboard keys `1`–`9`; `Backspace` and `Delete` erase the selected cell. Players can resign after confirming; resignation awards the opponent a win.
- Each match has a server-enforced **20-minute time limit**. A player who has already solved before the deadline wins when time expires; if neither player solves, the match is a draw. The deadline is stored in Neon and checked by the API, not trusted to the browser clock.
- Match Rating is separate from the solo puzzle leaderboard. New players start at **1200**; a chess-style Elo calculation with K=32 updates both ratings when both players have finished. This delay prevents the second player from inferring the result from a rating change before completing their own race.
- Match puzzle generation and final grid validation happen on the API. The solution is not returned to either browser.

Match API routes:
- `GET /api/matchmaking/profile` — your Match Rating and top 20 players.
- `GET /api/matchmaking/status` — current queue or active match.
- `POST /api/matchmaking/join` and `POST /api/matchmaking/leave` — enter or leave the queue.
- `GET /api/matches/:id` — match board and privacy-filtered result.
- `POST /api/matches/:id/finish` — submit a completed grid.
- `GET /api/matches/:id/chat` and `POST /api/matches/:id/chat` — private match messages.

## Leaderboard scoring

The session starts when the puzzle board is shown. For Community puzzles, this is when the player opens the selected puzzle. The game records:
- Active solving time, excluding time explicitly spent paused.
- Total time, including paused duration, plus paused seconds shown separately.
- Number of pauses and resumes.
- Mistakes and hints used.

The lower penalty time ranks higher:

`penalty time = total seconds + (pauses × 15) + (resumes × 5) + (mistakes × 45) + (hints × 90)`

The public leaderboard shows each verified account's best result per difficulty using that combined score. The values are submitted by the browser and are intended for friendly progress tracking, not as a tamper-proof competitive ranking system.

API routes:
- `GET /api/leaderboard` — public leaderboard; accepts an optional `difficulty` filter.
- `POST /api/leaderboard/scores` — save a completed result for the signed-in account.
- `POST /api/community/puzzles` — publish a unique, validated puzzle with an optional note and automatic category.
- `POST /api/community/puzzles/:id/like` — toggle the signed-in account's like.
- `POST /api/community/puzzles/:id/solve` — count the first verified-account solve for a puzzle.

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
