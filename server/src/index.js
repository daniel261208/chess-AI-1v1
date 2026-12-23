import http from "node:http";
import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import { Server } from "socket.io";
import { Chess } from "chess.js";
import { analyzePosition } from "./coach.js";
import { initializeDatabase, pool } from "./db.js";
import { puzzles } from "./puzzles.js";

const app = express();
const httpServer = http.createServer(app);
const allowedOrigin = process.env.CLIENT_ORIGIN ?? "http://localhost:5173";
const io = new Server(httpServer, { cors: { origin: allowedOrigin } });
const rooms = new Map();
let puzzleIndex = 0;

app.use(cors({ origin: allowedOrigin }));
app.use(express.json({ limit: "16kb" }));

app.get("/health", async (_req, res) => {
  if (pool) {
    try {
      await pool.query("SELECT 1");
    } catch (error) {
      console.error("Database health check failed:", error.message);
      return res.status(503).json({ ok: false, database: "unavailable" });
    }
  }
  res.json({ ok: true, database: pool ? "connected" : "not-configured" });
});

app.post("/api/coach/move", (req, res) => {
  try {
    const result = analyzePosition(req.body?.fen, req.body?.difficulty);
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/puzzles/next", (_req, res) => {
  const puzzle = puzzles[puzzleIndex % puzzles.length];
  puzzleIndex += 1;
  const { solution: _solution, ...publicPuzzle } = puzzle;
  res.json(publicPuzzle);
});

app.post("/api/puzzles/solve", async (req, res) => {
  const { puzzleId, move, username } = req.body ?? {};
  const puzzle = puzzles.find((item) => item.id === puzzleId);
  if (!puzzle || typeof move !== "string" || typeof username !== "string" || !username.trim()) {
    return res.status(400).json({ error: "Puzzle, move, and username are required." });
  }
  const correct = move.trim().toLowerCase() === puzzle.solution.toLowerCase();
  if (correct && pool) {
    try {
      await pool.query(
        `INSERT INTO users (username, score, puzzles_solved) VALUES ($1, 10, 1)
         ON CONFLICT (username) DO UPDATE SET score = users.score + 10, puzzles_solved = users.puzzles_solved + 1`,
        [username.trim().slice(0, 30)]
      );
    } catch (error) {
      console.error("Could not save puzzle score:", error.message);
      return res.status(503).json({ error: "לא ניתן לשמור את הניקוד כרגע." });
    }
  }
  res.json({ correct, points: correct ? 10 : 0 });
});

app.get("/api/users/:username", async (req, res) => {
  if (!pool) return res.status(503).json({ error: "Database is not configured." });
  try {
    const { rows } = await pool.query("SELECT username, score, puzzles_solved FROM users WHERE username = $1", [req.params.username]);
    res.json(rows[0] ?? { username: req.params.username, score: 0, puzzles_solved: 0 });
  } catch (error) {
    console.error("Could not load user:", error.message);
    res.status(503).json({ error: "לא ניתן לטעון נתוני משתמש." });
  }
});

io.on("connection", (socket) => {
  socket.on("create_room", ({ username } = {}, acknowledge = () => {}) => {
    if (!validUsername(username)) return acknowledge({ error: "יש להזין שם משתמש תקין." });
    let code;
    do code = Math.random().toString(36).slice(2, 8).toUpperCase(); while (rooms.has(code));
    const room = newRoom(code, username.trim());
    room.players[0].id = socket.id;
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.username = username.trim();
    acknowledge({ code, color: "w" });
  });

  socket.on("join_room", ({ code, username } = {}, acknowledge = () => {}) => {
    const room = rooms.get(String(code ?? "").toUpperCase());
    if (!room) return acknowledge({ error: "החדר לא נמצא." });
    if (!validUsername(username)) return acknowledge({ error: "יש להזין שם משתמש תקין." });
    if (room.players.length >= 2) return acknowledge({ error: "החדר מלא." });
    if (room.players.some((player) => player.username === username.trim())) return acknowledge({ error: "שם המשתמש כבר בחדר." });
    room.players.push({ id: socket.id, username: username.trim(), color: "b" });
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.username = username.trim();
    startClock(room);
    io.to(room.code).emit("game_start", roomSnapshot(room));
    acknowledge({ code: room.code, color: "b" });
  });

  socket.on("find_match", ({ username } = {}, acknowledge = () => {}) => {
    if (!validUsername(username)) return acknowledge({ error: "יש להזין שם משתמש תקין." });
    const waiting = [...rooms.values()].find((room) => room.players.length === 1 && room.matchmaking);
    if (waiting) {
      roomAddPlayer(waiting, socket, username.trim(), "b");
      startClock(waiting);
      io.to(waiting.code).emit("game_start", roomSnapshot(waiting));
      acknowledge({ code: waiting.code, color: "b" });
    } else {
      const code = `Q${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const room = newRoom(code, username.trim());
      room.matchmaking = true;
      rooms.set(code, room);
      roomAddPlayer(room, socket, username.trim(), "w");
      acknowledge({ code, color: "w", waiting: true });
    }
  });

  socket.on("make_move", ({ from, to, promotion } = {}, acknowledge = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.find((item) => item.id === socket.id);
    if (!room || !player || room.players.length !== 2) return acknowledge({ error: "המשחק אינו פעיל." });
    if (room.game.turn() !== player.color) return acknowledge({ error: "זה לא התור שלך." });
    const activeColor = room.game.turn();
    const remaining = room.clocks[activeColor] - (Date.now() - room.clockStartedAt) / 1000;
    if (remaining <= 0) {
      finishRoom(room, room.players.find((item) => item.color !== activeColor)?.username ?? null, "time");
      return acknowledge({ error: "הזמן שלך נגמר." });
    }
    try {
      const move = room.game.move({ from, to, promotion: promotion ?? "q" });
      room.clocks[activeColor] = remaining;
      room.clockStartedAt = Date.now();
      const state = { ...roomSnapshot(room), lastMove: { from: move.from, to: move.to } };
      io.to(room.code).emit("sync_board", state);
      if (room.game.isGameOver()) {
        finishRoom(room, room.game.isCheckmate() ? player.username : null, "finished");
      }
      acknowledge({ ok: true });
    } catch {
      acknowledge({ error: "המהלך אינו חוקי." });
    }
  });

  socket.on("resign", (_payload, acknowledge = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.find((item) => item.id === socket.id);
    if (!room || !player) return acknowledge({ error: "המשחק אינו פעיל." });
    const winner = room.players.find((item) => item.id !== socket.id)?.username ?? null;
    finishRoom(room, winner, "resign");
    acknowledge({ ok: true });
  });

  socket.on("offer_draw", (_payload, acknowledge = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.players.length !== 2) return acknowledge({ error: "המשחק אינו פעיל." });
    io.to(room.code).emit("draw_offered", { username: socket.data.username });
    acknowledge({ ok: true });
  });

  socket.on("accept_draw", (_payload, acknowledge = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.players.length !== 2) return acknowledge({ error: "המשחק אינו פעיל." });
    finishRoom(room, null, "draw");
    acknowledge({ ok: true });
  });

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.players.length === 1) {
      rooms.delete(room.code);
      return;
    }
    const disconnectedPlayer = room.players.find((player) => player.id === socket.id);
    const winner = room.players.find((player) => player.id !== socket.id)?.username ?? null;
    if (disconnectedPlayer) finishRoom(room, winner, "disconnect");
  });
});

function validUsername(value) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 30;
}

function newRoom(code, username) {
  return {
    code,
    game: new Chess(),
    players: [{ id: null, username, color: "w" }],
    matchmaking: false,
    clocks: { w: 600, b: 600 },
    clockStartedAt: null,
    timer: null
  };
}

function roomAddPlayer(room, socket, username, color) {
  room.players[0].id ??= socket.id;
  if (color === "b") room.players.push({ id: socket.id, username, color });
  socket.join(room.code);
  socket.data.roomCode = room.code;
  socket.data.username = username;
}

function roomSnapshot(room) {
  return {
    code: room.code,
    fen: room.game.fen(),
    pgn: room.game.pgn(),
    turn: room.game.turn(),
    clocks: clockState(room),
    players: room.players.map(({ username, color }) => ({ username, color })),
    gameOver: room.game.isGameOver()
  };
}

function clockState(room) {
  const clocks = { ...room.clocks };
  if (room.clockStartedAt !== null && room.players.length === 2) {
    clocks[room.game.turn()] = Math.max(0, clocks[room.game.turn()] - (Date.now() - room.clockStartedAt) / 1000);
  }
  return clocks;
}

function startClock(room) {
  room.clockStartedAt = Date.now();
  room.timer = setInterval(() => {
    const activeColor = room.game.turn();
    const clocks = clockState(room);
    if (clocks[activeColor] <= 0) {
      finishRoom(room, room.players.find((player) => player.color !== activeColor)?.username ?? null, "time");
      return;
    }
    io.to(room.code).emit("clock_tick", clocks);
  }, 1000);
}

function finishRoom(room, winner, reason) {
  io.to(room.code).emit("game_over", { winner, reason });
  if (pool) {
    pool.query(
      "INSERT INTO games (game_id, player1, player2, moves_list, winner) VALUES ($1, $2, $3, $4, $5)",
      [randomUUID(), room.players[0]?.username ?? "unknown", room.players[1]?.username ?? "unknown", room.game.history(), winner]
    ).catch((error) => console.error("Could not save finished game:", error.message));
  }
  if (room.timer) clearInterval(room.timer);
  room.gameOver = true;
  rooms.delete(room.code);
}

const port = Number(process.env.PORT ?? 3001);
await initializeDatabase();
httpServer.listen(port, () => console.log(`KnightCoach API listening on ${port}`));
