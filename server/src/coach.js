import { Chess } from "chess.js";

const pieceValues = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

function evaluate(game) {
  if (game.isCheckmate()) return -100_000;
  if (game.isDraw()) return 0;

  const board = game.board();
  let score = 0;
  for (let rowIndex = 0; rowIndex < board.length; rowIndex += 1) {
    const row = board[rowIndex];
    for (const piece of row) {
      if (!piece) continue;
      const sign = piece.color === game.turn() ? 1 : -1;
      const rank = 7 - rowIndex;
      const file = row.indexOf(piece);
      const centerDistance = Math.abs(3.5 - file) + Math.abs(3.5 - rank);
      score += sign * pieceValues[piece.type];
      if (piece.type === "p") score += sign * ((piece.color === "w" ? rank : 7 - rank) * 3 + (7 - centerDistance) * 3);
      if (piece.type === "n" || piece.type === "b") {
        score += sign * (7 - centerDistance) * 5;
        if (rank !== (piece.color === "w" ? 0 : 7)) score += sign * 18;
      }
    }
  }
  return score;
}

function search(game, depth, alpha, beta) {
  if (depth === 0 || game.isGameOver()) return evaluate(game);
  let best = -Infinity;
  const moves = game.moves({ verbose: true }).sort((a, b) => Number(Boolean(b.captured)) - Number(Boolean(a.captured)));
  for (const move of moves) {
    game.move(move);
    const score = -search(game, depth - 1, -beta, -alpha);
    game.undo();
    best = Math.max(best, score);
    alpha = Math.max(alpha, score);
    if (alpha >= beta) break;
  }
  return best;
}

export function analyzePosition(fen, difficulty = "medium") {
  if (typeof fen !== "string" || fen.length > 100) {
    throw new TypeError("FEN must be a string shorter than 100 characters.");
  }
  const game = new Chess(fen);
  const depth = { easy: 1, medium: 2, hard: 3 }[difficulty];
  if (!depth) throw new RangeError("Difficulty must be easy, medium, or hard.");

  const candidates = game.moves({ verbose: true }).map((move) => {
    game.move(move);
    const score = -search(game, depth - 1, -Infinity, Infinity);
    game.undo();
    return { move, score };
  }).sort((a, b) => b.score - a.score).slice(0, 3);

  if (!candidates.length) return { bestMove: null, alternatives: [], explanation: "אין מהלכים חוקיים בעמדה." };
  const best = candidates[0].move;
  const reason = best.captured
    ? `המהלך ${best.san} זוכה בכלי ומשפר את החומר.`
    : best.san.includes("+") || best.san.includes("#")
      ? `המהלך ${best.san} יוצר איום ישיר על המלך.`
      : `המהלך ${best.san} משפר את הפעילות ושומר על עמדה מאוזנת.`;
  return {
    bestMove: { from: best.from, to: best.to, san: best.san },
    alternatives: candidates.slice(1).map(({ move }) => ({ from: move.from, to: move.to, san: move.san })),
    explanation: reason
  };
}
