# KnightCoach

KnightCoach is a Hebrew, right-to-left chess coaching MVP with three modes:

- **Coach:** play against Stockfish 19 Lite in a Web Worker, get the best move and alternatives, and receive spoken Hebrew feedback on your move.
- **Online:** create a private room, join by code, or enter random matchmaking. Moves are validated and synchronized by Socket.IO.
- **Puzzles:** solve short opening challenges for 10 points each.

The board validates moves with `chess.js`, supports click-to-move and drag-and-drop, and offers all four promotion choices. Check is highlighted on the king's square, checkmate displays the winner, and the coach's recommendation and explanation appear above the board. Coach mode includes Stockfish's evaluation bar and a takeback control that lets the player retry their last move. Move, coaching, and legal-move animations respect reduced-motion preferences.

The local rating starts at 100 and increases by 10 points for each solved puzzle, up to 3500. Rank names progress from beginner to Grandmaster; the rating and rank are stored in the browser. Five Stockfish coach levels unlock by rating: trainee at 100, forward-thinker at 800, tactician at 1600, strategist at 2400, and grandmaster at 3200. Each level adjusts Stockfish's skill setting and search depth.

## Run locally

Requirements: Node.js 22.12+ (or 20.19+) and npm.

```sh
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API listens on port 3001. User name and score are kept in the browser. Without a database, the API reports `database: "not-configured"`; database-backed puzzle score updates and game history are enabled when `DATABASE_URL` is set.

## Run with PostgreSQL

Install Docker Compose, then run:

```sh
docker compose up --build
```

The app is available at [http://localhost:5173](http://localhost:5173), the API at [http://localhost:3001](http://localhost:3001), and the health check at [http://localhost:3001/health](http://localhost:3001/health).

## API

- `POST /api/coach/move` — body `{ "fen": "...", "difficulty": "easy|medium|hard" }`
- `GET /api/puzzles/next` — next puzzle (solution is not exposed)
- `POST /api/puzzles/solve` — body `{ "puzzleId": "...", "move": "e4", "username": "..." }`
- `GET /api/users/:username` — stored score and solved-puzzle count (requires PostgreSQL)
- `GET /health` — API and database status

Socket.IO events include `create_room`, `join_room`, `find_match`, `make_move`, `sync_board`, `offer_draw`, `accept_draw`, and `resign`.

The Coach screen runs the bundled Stockfish 19 Lite single-threaded WebAssembly engine locally in the browser. The separate `POST /api/coach/move` endpoint remains a lightweight minimax API. Stockfish is GPL-3.0 licensed; its license is included at `client/public/stockfish/COPYING.txt`. Accounts/authentication and production deployment configuration remain follow-up work.
