import pg from "pg";

const { Pool } = pg;
export const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;

export async function initializeDatabase() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      score INTEGER NOT NULL DEFAULT 0,
      puzzles_solved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS games (
      game_id TEXT PRIMARY KEY,
      player1 TEXT NOT NULL,
      player2 TEXT NOT NULL,
      moves_list JSONB NOT NULL DEFAULT '[]',
      winner TEXT,
      finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS puzzles (
      puzzle_id TEXT PRIMARY KEY,
      board_position TEXT NOT NULL,
      correct_move TEXT NOT NULL,
      hint_text TEXT NOT NULL
    );
  `);
  await Promise.all([
    pool.query(
      `INSERT INTO puzzles (puzzle_id, board_position, correct_move, hint_text)
       VALUES ($1, $2, $3, $4) ON CONFLICT (puzzle_id) DO NOTHING`,
      ["opening-center", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e4", "פתח את המשחק עם רגלי מרכזי."]
    ),
    pool.query(
      `INSERT INTO puzzles (puzzle_id, board_position, correct_move, hint_text)
       VALUES ($1, $2, $3, $4) ON CONFLICT (puzzle_id) DO NOTHING`,
      ["develop-knight", "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "פתח כלי קל לכיוון המרכז."]
    ),
    pool.query(
      `INSERT INTO puzzles (puzzle_id, board_position, correct_move, hint_text)
       VALUES ($1, $2, $3, $4) ON CONFLICT (puzzle_id) DO NOTHING`,
      ["develop-bishop", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "פתח את הפרש לכיוון המרכז."]
    )
  ]);
}
