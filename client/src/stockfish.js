import { Chess } from "chess.js";

const COACH_STRENGTH = {
  easy: { depth: 4, skillLevel: 0 },
  steady: { depth: 6, skillLevel: 4 },
  medium: { depth: 9, skillLevel: 8 },
  hard: { depth: 12, skillLevel: 14 },
  veryHard: { depth: 15, skillLevel: 20 }
};
const ENGINE_PATH = `${import.meta.env.BASE_URL}stockfish/stockfish-19-lite-single.js`;

export class StockfishEngine {
  constructor({ onReady, onError }) {
    this.worker = new Worker(ENGINE_PATH);
    this.activeAnalysis = null;
    this.queue = Promise.resolve();
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {});
    this.worker.onmessage = ({ data }) => this.handleMessage(String(data));
    this.worker.onerror = () => {
      const error = new Error("לא ניתן להפעיל את מנוע Stockfish.");
      this.fail(error);
      onError(error);
    };
    this.onReady = onReady;
    this.worker.postMessage("uci");
  }

  analyze(fen, difficulty) {
    const strength = COACH_STRENGTH[difficulty];
    if (!strength) return Promise.reject(new Error("רמת קושי לא תקינה."));
    try {
      new Chess(fen);
    } catch (error) {
      return Promise.reject(error);
    }

    const task = this.queue.then(async () => {
      await this.ready;
      return this.runAnalysis(fen, strength);
    });
    this.queue = task.catch(() => {});
    return task;
  }

  runAnalysis(fen, strength) {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.worker.terminate();
        this.activeAnalysis = null;
        reject(new Error("Stockfish ארך זמן רב מדי. נסה שוב."));
      }, 20000);
      this.activeAnalysis = { fen, resolve, reject, timeout, lines: new Map() };
      this.worker.postMessage(`setoption name Skill Level value ${strength.skillLevel}`);
      this.worker.postMessage("ucinewgame");
      this.worker.postMessage(`position fen ${fen}`);
      this.worker.postMessage(`go depth ${strength.depth}`);
    });
  }

  handleMessage(line) {
    if (line === "uciok") {
      this.worker.postMessage("setoption name MultiPV value 3");
      this.worker.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      this.resolveReady();
      this.onReady();
      return;
    }

    const active = this.activeAnalysis;
    if (!active) return;
    const info = line.match(/\bdepth (\d+)\b.*?\bmultipv (\d+)\b.*?\bscore (cp|mate) (-?\d+)\b.*?\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
    if (info) {
      const [, depth, variation, scoreType, scoreValue, move] = info;
      const previous = active.lines.get(Number(variation));
      if (!previous || Number(depth) >= previous.depth) {
        active.lines.set(Number(variation), {
          depth: Number(depth),
          move,
          score: { type: scoreType, value: Number(scoreValue) }
        });
      }
      return;
    }

    const best = line.match(/^bestmove\s+(\S+)/);
    if (!best) return;
    window.clearTimeout(active.timeout);
    this.activeAnalysis = null;
    try {
      active.resolve(toAnalysis(active.fen, best[1], active.lines));
    } catch (error) {
      active.reject(error);
    }
  }

  fail(error) {
    this.rejectReady(error);
    if (this.activeAnalysis) {
      window.clearTimeout(this.activeAnalysis.timeout);
      this.activeAnalysis.reject(error);
      this.activeAnalysis = null;
    }
  }

  dispose() {
    this.fail(new Error("ניתוח Stockfish הופסק."));
    this.worker.terminate();
  }
}

function toAnalysis(fen, bestMoveUci, lines) {
  const bestLine = lines.get(1);
  const uciMoves = [bestMoveUci, ...[...lines.entries()]
    .sort(([first], [second]) => first - second)
    .map(([, line]) => line.move)]
    .filter((move, index, all) => move !== "(none)" && all.indexOf(move) === index);
  const moves = uciMoves.flatMap((uci) => {
    const game = new Chess(fen);
    const match = uci.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
    if (!match) return [];
    try {
      const move = game.move({
        from: match[1],
        to: match[2],
        ...(match[3] ? { promotion: match[3] } : {})
      });
      return [{ from: move.from, to: move.to, promotion: move.promotion, san: move.san, captured: move.captured, piece: move.piece }];
    } catch {
      return [];
    }
  });
  const best = moves[0] ?? null;
  const guidance = getMoveGuidance(best);
  const alternatives = moves.slice(1, 3).map((move) => ({ ...move, ...getMoveGuidance(move) }));
  return { bestMove: best, alternatives, ...guidance, score: bestLine?.score ?? null };
}

function getMoveGuidance(move) {
  if (!move) return { instruction: "אין מהלך חוקי", explanation: "אין מהלכים חוקיים בעמדה." };
  const instruction = `שחק ${move.san}`;
  const capturedPieceNames = { p: "רגלי", n: "פרש", b: "רץ", r: "צריח", q: "מלכה" };
  const isCentralFile = ["d", "e"].includes(move.to[0]);
  const isCentralSquare = ["c", "d", "e", "f"].includes(move.to[0]) && Number(move.to[1]) >= 3 && Number(move.to[1]) <= 6;

  const explanation = move.san.includes("#")
    ? "זה מט ומסיים את המשחק לטובתך."
    : move.san.includes("+")
      ? "השח מאלץ את היריב להתגונן ומעניק לך יוזמה."
      : move.captured
        ? `אתה לוכד ${capturedPieceNames[move.captured] ?? "כלי"} ומרוויח חומר.`
        : move.san.startsWith("O-O")
          ? "ההצרחה מגינה על המלך ומחברת את הצריח למשחק."
          : move.piece === "p" && isCentralFile && ["4", "5"].includes(move.to[1])
            ? "הרגלי משתלט על המרכז ופותח קווים לרץ ולמלכה."
            : ["n", "b"].includes(move.piece) && isCentralSquare
              ? "פיתוח הכלי לכיוון המרכז מגדיל את השליטה שלך בלוח."
              : "Stockfish מדרג את המהלך הזה כחזק ביותר, והוא משפר את פעילות הכלים בעמדה.";

  return { instruction, explanation };
}
