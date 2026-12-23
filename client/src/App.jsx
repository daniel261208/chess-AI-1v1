import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { io } from "socket.io-client";
import { StockfishEngine } from "./stockfish";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3001";
const GLYPHS = {
  w: { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" },
  b: { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" }
};
const RANKS = [
  { min: 100, name: "מתחיל" },
  { min: 500, name: "חובבן" },
  { min: 1000, name: "בינוני" },
  { min: 1500, name: "מתקדם" },
  { min: 2000, name: "מומחה" },
  { min: 2500, name: "אמן" },
  { min: 3000, name: "מאסטר" },
  { min: 3500, name: "רב־אמן · Grandmaster" }
];
const COACH_LEVELS = [
  { value: "easy", name: "מתלמד", minRating: 100 },
  { value: "steady", name: "חושב קדימה", minRating: 800 },
  { value: "medium", name: "טקטיקן", minRating: 1600 },
  { value: "hard", name: "אסטרטג", minRating: 2400 },
  { value: "veryHard", name: "רב־אמן", minRating: 3200 }
];
const MAX_RATING = 3500;

function getHighestCoachLevel(rating) {
  const unlocked = COACH_LEVELS.filter((level) => rating >= level.minRating);
  return unlocked[unlocked.length - 1]?.value ?? "easy";
}

function getChessRank(score) {
  const rating = Math.min(MAX_RATING, Math.max(100, score));
  const index = RANKS.findIndex((rank, rankIndex) => rating < (RANKS[rankIndex + 1]?.min ?? Infinity));
  const current = RANKS[index];
  const next = RANKS[index + 1];
  const progress = next
    ? ((rating - current.min) / (next.min - current.min)) * 100
    : 100;
  return { current, next, progress };
}

async function request(path, options) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers }
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? "הבקשה נכשלה.");
  return payload;
}

function freshGame(fen) {
  return fen ? new Chess(fen) : new Chess();
}

function scoreInCentipawns(score) {
  if (!score) return null;
  return score.type === "mate"
    ? Math.sign(score.value) * (100000 - Math.min(Math.abs(score.value), 999))
    : score.value;
}

function evaluatePlayedMove(playedMove, baseline, response) {
  const bestMove = baseline.bestMove;
  if (!bestMove) return null;
  const matchedRecommendation = bestMove.from === playedMove.from &&
    bestMove.to === playedMove.to &&
    bestMove.promotion === playedMove.promotion;
  if (matchedRecommendation) {
    return {
      label: "מהלך מצוין",
      bestMove: bestMove.san,
      recommendedMove: bestMove,
      explanation: `שיחקת את ההמלצה הטובה ביותר של Stockfish: ${bestMove.san}.`
    };
  }

  const initialScore = scoreInCentipawns(baseline.score);
  const replyScore = scoreInCentipawns(response.score);
  if (initialScore === null || replyScore === null) {
    return {
      label: "המהלך נבדק",
      bestMove: bestMove.san,
      recommendedMove: bestMove,
      explanation: `Stockfish ממליץ על ${bestMove.san} במקום ${playedMove.san}.`
    };
  }

  const lostPawns = Math.max(0, (initialScore + replyScore) / 100);
  const label = lostPawns <= 0.25 ? "מהלך טוב"
    : lostPawns <= 0.75 ? "כדאי לדייק יותר"
      : lostPawns <= 1.5 ? "אי־דיוק"
        : "טעות משמעותית";
  const explanation = lostPawns <= 0.25
    ? `המהלך ${playedMove.san} שומר היטב על העמדה. המהלך הטוב ביותר היה ${bestMove.san}.`
    : `המהלך ${playedMove.san} ויתר על כ־${lostPawns.toFixed(1)} רגלים בהערכה. ${bestMove.san} היה המהלך הטוב ביותר.`;
  return { label, bestMove: bestMove.san, recommendedMove: bestMove, explanation };
}

function findKingSquare(game, color) {
  const board = game.board();
  for (let row = 0; row < board.length; row += 1) {
    for (let file = 0; file < board[row].length; file += 1) {
      const piece = board[row][file];
      if (piece?.type === "k" && piece.color === color) {
        return `${"abcdefgh"[file]}${8 - row}`;
      }
    }
  }
  return null;
}

function speakCoachMessage(enabled, text) {
  if (!enabled || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "he-IL";
  utterance.rate = 0.94;
  const hebrewVoice = window.speechSynthesis.getVoices().find((voice) => voice.lang.toLowerCase().startsWith("he"));
  if (hebrewVoice) utterance.voice = hebrewVoice;
  window.speechSynthesis.speak(utterance);
}

export default function App() {
  const [username, setUsername] = useState(() => localStorage.getItem("knightcoach.username") ?? "");
  const [nameInput, setNameInput] = useState(username);
  const [score, setScore] = useState(() => {
    const storedScore = Number(localStorage.getItem("knightcoach.score") ?? 100);
    return Math.min(MAX_RATING, Math.max(100, Number.isFinite(storedScore) ? storedScore : 100));
  });
  const [mode, setMode] = useState("home");
  const [error, setError] = useState("");

  function start() {
    const name = nameInput.trim();
    if (!name) return setError("נא להזין שם לפני שמתחילים.");
    if (name.length > 30) return setError("השם יכול להכיל עד 30 תווים.");
    localStorage.setItem("knightcoach.username", name);
    setUsername(name);
    setError("");
  }

  function addPoints(points) {
    setScore((current) => {
      const next = Math.min(MAX_RATING, current + points);
      localStorage.setItem("knightcoach.score", String(next));
      return next;
    });
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => setMode("home")} aria-label="חזרה למסך הבית">
          <span className="brand-mark">♞</span>
          <span>Knight<span>Coach</span></span>
        </button>
        <div className="profile">
          <span className="avatar">{username ? username[0].toUpperCase() : "♙"}</span>
          <div className="profile-copy">
            <strong>{username || "אורח"}</strong>
            <span>{getChessRank(score).current.name} · {score} נק׳</span>
          </div>
        </div>
      </header>

      <main>
        {!username ? (
          <section className="welcome-panel">
            <div className="eyebrow"><span className="eyebrow-dot" /> המסע שלך מתחיל כאן</div>
            <h1>כל מהלך הוא<br /><em>הזדמנות ללמוד.</em></h1>
            <p>שחק, פתור חידות ושפר את המשחק שלך — מהלך אחד בכל פעם.</p>
            <form className="name-form" onSubmit={(event) => { event.preventDefault(); start(); }}>
              <label htmlFor="username">איך קוראים לך?</label>
              <div className="input-row">
                <input id="username" value={nameInput} onChange={(event) => { setNameInput(event.target.value); setError(""); }} placeholder="השם שלך" maxLength={30} autoComplete="nickname" />
                <button className="primary-button" type="submit">בואו נתחיל <span>←</span></button>
              </div>
              {error && <p className="error-text">{error}</p>}
            </form>
          </section>
        ) : mode === "home" ? (
          <Home username={username} score={score} onSelect={setMode} />
        ) : (
          <GameScreen
            mode={mode}
            username={username}
            rating={score}
            onBack={() => { setMode("home"); setError(""); }}
            onAddPoints={addPoints}
            onError={setError}
            error={error}
          />
        )}
      </main>
      <footer className="footer"><span>♞</span> חשיבה חדה. מהלך חכם.</footer>
    </div>
  );
}

function Home({ username, score, onSelect }) {
  const rank = getChessRank(score);
  return (
    <section className="home-content">
      <div className="home-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-dot" /> מוכן למהלך הבא?</div>
          <h1>שלום, {username}<span className="hello-mark">.</span></h1>
          <p>בחר את הדרך שלך להשתפר היום.</p>
        </div>
        <div className="score-card">
          <span className="score-icon">✦</span>
          <div className="rating-details">
            <small>דירוג שחמט · {score} / {MAX_RATING}</small>
            <strong>{rank.current.name}</strong>
            <div className="rating-track" role="progressbar" aria-label="התקדמות לדרגת השחמט הבאה" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(rank.progress)}>
              <span style={{ width: `${rank.progress}%` }} />
            </div>
            <small>{rank.next ? `${rank.next.min - score} נק׳ לדרגת ${rank.next.name}` : "הגעת לדרגת Grandmaster!"}</small>
          </div>
        </div>
      </div>
      <div className="mode-grid">
        <ModeCard number="01" title="מאמן אישי" description="שחק מול המאמן וקבל הצעות והסברים על כל עמדה." icon="♞" color="green" action="לשחק מול המאמן" onClick={() => onSelect("coach")} />
        <ModeCard number="02" title="משחק אונליין" description="אתגר חבר או מצא יריב למשחק בזמן אמת." icon="♟" color="blue" action="למצוא משחק" onClick={() => onSelect("multiplayer")} />
        <ModeCard number="03" title="אתגרי שחמט" description="פתור חידות קצרות, הרווח נקודות וחדד את הטקטיקה." icon="✧" color="orange" action="לפתור חידה" onClick={() => onSelect("puzzles")} />
      </div>
      <div className="home-note"><span>✦</span><span><strong>התקדמות קטנה, משחק גדול.</strong> כל פתרון נכון מזכה אותך ב־10 נקודות.</span></div>
    </section>
  );
}

function ModeCard({ number, title, description, icon, color, action, onClick }) {
  return (
    <button className={`mode-card ${color}`} onClick={onClick}>
      <span className="card-number">{number}</span>
      <span className="mode-icon">{icon}</span>
      <span className="mode-title">{title}</span>
      <span className="mode-description">{description}</span>
      <span className="mode-action">{action}<span>←</span></span>
    </button>
  );
}

function GameScreen({ mode, username, rating, onBack, onAddPoints, onError, error }) {
  const gameRef = useRef(freshGame());
  const [fen, setFen] = useState(gameRef.current.fen());
  const [selected, setSelected] = useState(null);
  const [lastMove, setLastMove] = useState(null);
  const [coach, setCoach] = useState(null);
  const [evaluation, setEvaluation] = useState(null);
  const [speechEnabled, setSpeechEnabled] = useState(true);
  const [difficulty, setDifficulty] = useState(() => getHighestCoachLevel(rating));
  const difficultyRef = useRef(difficulty);
  const [thinking, setThinking] = useState(false);
  const [engineState, setEngineState] = useState("loading");
  const [puzzle, setPuzzle] = useState(null);
  const [puzzleStatus, setPuzzleStatus] = useState("");
  const [puzzleSubmitting, setPuzzleSubmitting] = useState(false);
  const [promotionRequest, setPromotionRequest] = useState(null);
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [room, setRoom] = useState(null);
  const [myColor, setMyColor] = useState("w");
  const [waiting, setWaiting] = useState(false);
  const socketRef = useRef(null);
  const stockfishRef = useRef(null);
  const puzzleSubmittingRef = useRef(false);
  const game = gameRef.current;
  const puzzleMode = mode === "puzzles";
  const onlineMode = mode === "multiplayer";
  const coachMode = mode === "coach";

  const legalTargets = useMemo(() => selected ? game.moves({ square: selected, verbose: true }).map((move) => move.to) : [], [selected, fen, game]);
  const speechSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

  useEffect(() => {
    if (!puzzleMode) return;
    loadPuzzle();
  }, [puzzleMode]);

  useEffect(() => {
    if (!onlineMode) return;
    const socket = io(API_URL, { transports: ["websocket", "polling"] });
    socketRef.current = socket;
    socket.on("connect_error", () => onError("לא ניתן להתחבר לשרת המשחק. ודא שהשרת פועל ונסה שוב."));
    socket.on("game_start", (state) => { setRoom(state); setWaiting(false); setRoomCode(state.code); });
    socket.on("sync_board", (state) => updateOnlineGame(state));
    socket.on("clock_tick", (clocks) => setRoom((current) => current ? { ...current, clocks } : current));
    socket.on("game_over", ({ winner, reason }) => {
      setRoom((current) => current ? { ...current, gameOver: true, winner, reason } : current);
    });
    socket.on("draw_offered", ({ username: offerer }) => {
      if (offerer !== username && window.confirm(`${offerer} מציע תיקו. לקבל?`)) {
        socket.emit("accept_draw", {}, () => {});
      }
    });
    return () => { socket.disconnect(); socketRef.current = null; };
  }, [onlineMode, onError, username]);

  useEffect(() => {
    if (!coachMode) return;
    const engine = new StockfishEngine({
      onReady: () => {
        setEngineState("ready");
        setThinking(true);
        const position = gameRef.current.fen();
        void engine.analyze(position, difficultyRef.current).then((advice) => {
          if (stockfishRef.current === engine && gameRef.current.fen() === position) {
            setCoach(advice);
            setEvaluation(advice.score ?? null);
          }
        }).catch((analysisError) => {
          if (stockfishRef.current === engine) {
            setEngineState("error");
            onError(analysisError.message);
          }
        }).finally(() => {
          if (stockfishRef.current === engine) setThinking(false);
        });
      },
      onError: (engineError) => {
        setEngineState("error");
        onError(engineError.message);
      }
    });
    stockfishRef.current = engine;
    return () => {
      engine.dispose();
      stockfishRef.current = null;
      window.speechSynthesis?.cancel();
      setEngineState("loading");
    };
  }, [coachMode, onError]);

  function updateOnlineGame(state) {
    try {
      gameRef.current = freshGame(state.fen);
      setFen(state.fen);
      setRoom((current) => ({ ...current, ...state }));
      setLastMove(state.lastMove ?? null);
      setSelected(null);
    } catch (moveError) {
      onError(`לא ניתן לסנכרן את הלוח: ${moveError.message}`);
    }
  }

  async function loadPuzzle() {
    setPuzzleStatus("");
    setPuzzle(null);
    try {
      const nextPuzzle = await request("/api/puzzles/next");
      setPuzzle(nextPuzzle);
      gameRef.current = freshGame(nextPuzzle.fen);
      setFen(nextPuzzle.fen);
      setLastMove(null);
      setSelected(null);
      setCoach(null);
      setEvaluation(null);
      onError("");
    } catch (loadError) {
      onError(loadError.message);
    }
  }

  function chooseSquare(square) {
    if (thinking || puzzleSubmitting || promotionRequest || game.isGameOver()) return;
    if (puzzleMode && !puzzle) return;
    if (puzzleStatus || (onlineMode && (!room || waiting || room.players?.length < 2 || room.gameOver || room.turn !== myColor))) return;
    if (selected && legalTargets.includes(square)) {
      attemptMove(selected, square);
      return;
    }
    const piece = game.get(square);
    if (piece && piece.color === game.turn()) setSelected(square);
    else setSelected(null);
  }

  function attemptMove(from, to) {
    const legalMove = game.moves({ square: from, verbose: true }).find((move) => move.to === to);
    if (!legalMove) return;
    if (legalMove.promotion) {
      setPromotionRequest({ from, to, color: legalMove.color });
      setSelected(null);
      return;
    }
    commitMove(from, to);
  }

  function handleSquareDrop(from, to) {
    if (thinking || puzzleSubmitting || promotionRequest || game.isGameOver()) return;
    if (onlineMode && (!room || waiting || room.players?.length < 2 || room.gameOver || room.turn !== myColor)) return;
    if (puzzleMode && (!puzzle || puzzleStatus)) return;
    attemptMove(from, to);
  }

  function commitMove(from, to, promotion = "q") {
    setPromotionRequest(null);
    if (onlineMode) {
      socketRef.current?.emit("make_move", { from, to, promotion }, (result) => {
        if (result?.error) onError(result.error);
      });
    } else if (puzzleMode) {
      solvePuzzle(from, to, promotion);
    } else {
      makeLocalMove(from, to, promotion);
    }
  }

  function makeLocalMove(from, to, promotion) {
    const previousPosition = game.fen();
    const level = difficulty;
    const baseline = coachMode ? stockfishRef.current?.analyze(previousPosition, level) : null;
    try {
      const move = game.move({ from, to, promotion });
      setFen(game.fen());
      setLastMove({ from: move.from, to: move.to });
      setSelected(null);
      setCoach(null);
      setEvaluation(null);
      if (coachMode && !game.isGameOver()) {
        void playCoachMove(game.fen(), baseline, move, level);
      }
    } catch (moveError) {
      onError(`המהלך לא בוצע: ${moveError.message}`);
    }
  }

  async function playCoachMove(position, baselinePromise, playedMove, level) {
    setThinking(true);
    try {
      let baseline = null;
      if (baselinePromise) {
        try {
          baseline = await baselinePromise;
        } catch (analysisError) {
          onError(analysisError.message);
        }
      }
      const responseAdvice = await stockfishRef.current.analyze(position, level);
      if (!responseAdvice.bestMove || gameRef.current.fen() !== position) return;
      const move = gameRef.current.move(responseAdvice.bestMove);
      setFen(gameRef.current.fen());
      setLastMove({ from: move.from, to: move.to });
      const feedback = baseline && playedMove ? evaluatePlayedMove(playedMove, baseline, responseAdvice) : null;
      let nextAdvice = responseAdvice;
      if (!gameRef.current.isGameOver()) {
        const nextPosition = gameRef.current.fen();
        nextAdvice = await stockfishRef.current.analyze(nextPosition, level);
        if (gameRef.current.fen() !== nextPosition) return;
      }
      setCoach({ ...nextAdvice, feedback });
      setEvaluation(nextAdvice.score ?? null);
      speakCoachMessage(speechEnabled, feedback
        ? `${feedback.label}. ${feedback.explanation} המאמן שיחק ${move.san}. עכשיו ${nextAdvice.instruction}. למה? ${nextAdvice.explanation}`
        : `${nextAdvice.instruction}. ${nextAdvice.explanation}`);
    } catch (coachError) {
      onError(coachError.message);
    } finally {
      setThinking(false);
    }
  }

  function undoLastTurn() {
    if (!coachMode || thinking) return;
    const history = game.history({ verbose: true });
    if (!history.length) return;

    const movesToUndo = game.turn() === "w" ? Math.min(2, history.length) : 1;
    for (let index = 0; index < movesToUndo; index += 1) game.undo();

    const position = game.fen();
    const previousMove = game.history({ verbose: true }).at(-1);
    setFen(position);
    setLastMove(previousMove ? { from: previousMove.from, to: previousMove.to } : null);
    setSelected(null);
    setCoach(null);
    setEvaluation(null);
    onError("");
    void requestHint(position);
  }

  async function requestHint(position = gameRef.current.fen()) {
    const engine = stockfishRef.current;
    if (!engine) {
      onError("מנוע Stockfish לא זמין כרגע.");
      return;
    }

    setThinking(true);
    try {
      const advice = await engine.analyze(position, difficulty);
      if (stockfishRef.current !== engine || gameRef.current.fen() !== position) return;
      setCoach(advice);
      setEvaluation(advice.score ?? null);
      if (advice.bestMove) {
        speakCoachMessage(speechEnabled, `${advice.instruction}. ${advice.explanation}`);
      }
    } catch (coachError) {
      if (stockfishRef.current === engine && gameRef.current.fen() === position) {
        setEngineState("error");
        onError(coachError.message);
      }
    } finally {
      if (stockfishRef.current === engine && gameRef.current.fen() === position) setThinking(false);
    }
  }

  async function solvePuzzle(from, to, promotion) {
    if (puzzleSubmittingRef.current) return;
    puzzleSubmittingRef.current = true;
    setPuzzleSubmitting(true);
    const candidate = freshGame(fen);
    let move;
    try {
      move = candidate.move({ from, to, promotion });
      const result = await request("/api/puzzles/solve", {
        method: "POST",
        body: JSON.stringify({ puzzleId: puzzle.id, move: move.san, username })
      });
      if (!result.correct) {
        setPuzzleStatus("לא הפעם — נסה מהלך אחר.");
        window.setTimeout(() => setPuzzleStatus(""), 1300);
        setSelected(null);
        return;
      }
      gameRef.current = candidate;
      setFen(candidate.fen());
      setLastMove({ from, to });
      setSelected(null);
      setPuzzleStatus("מהלך מצוין! +10 נקודות");
      onAddPoints(result.points);
    } catch (solveError) {
      onError(solveError.message);
    } finally {
      puzzleSubmittingRef.current = false;
      setPuzzleSubmitting(false);
    }
  }

  function createRoom() {
    socketRef.current?.emit("create_room", { username }, (result) => {
      if (result?.error) return onError(result.error);
      setRoomCode(result.code);
      setMyColor(result.color);
      setWaiting(true);
      setRoom({ code: result.code, players: [{ username, color: result.color }], fen: new Chess().fen(), turn: "w", clocks: { w: 600, b: 600 } });
      onError("");
    });
  }

  function joinRoom(code = joinCode) {
    socketRef.current?.emit("join_room", { code: code.trim().toUpperCase(), username }, (result) => {
      if (result?.error) return onError(result.error);
      setMyColor(result.color);
      setWaiting(false);
      setRoomCode(result.code);
      onError("");
    });
  }

  function findMatch() {
    socketRef.current?.emit("find_match", { username }, (result) => {
      if (result?.error) return onError(result.error);
      setMyColor(result.color);
      setRoomCode(result.code);
      setWaiting(Boolean(result.waiting));
      setRoom({ code: result.code, players: [{ username, color: result.color }], fen: new Chess().fen(), turn: "w", clocks: { w: 600, b: 600 } });
      onError("");
    });
  }

  function resign() {
    socketRef.current?.emit("resign", {}, (result) => {
      if (result?.error) onError(result.error);
    });
  }

  const title = coachMode ? "המאמן האישי" : puzzleMode ? "אתגר יומי" : "משחק אונליין";
  const subtitle = coachMode ? "משחקים, לומדים ומשתפרים." : puzzleMode ? "מצא את המהלך הנכון והרוויח נקודות." : "כל מהלך מסונכרן בזמן אמת.";
  const blackOrientation = onlineMode && myColor === "b";
  const interactionDisabled = thinking || puzzleSubmitting || Boolean(promotionRequest) || game.isGameOver() ||
    (onlineMode && (!room || waiting || room.players?.length < 2 || room.gameOver || room.turn !== myColor));
  const checkmateMessage = game.isCheckmate()
    ? onlineMode
      ? `${room?.players?.find((player) => player.color !== game.turn())?.username ?? room?.winner ?? "היריב"} ניצח במט!`
      : coachMode
        ? game.turn() === "w" ? "המאמן ניצח במט!" : "ניצחת במט!"
        : "מט! המשחק הוכרע."
    : null;
  const checkMessage = !checkmateMessage && game.isCheck()
    ? onlineMode
      ? game.turn() === myColor ? "אזהרה: המלך שלך בשח!" : "המלך של היריב בשח."
      : coachMode && game.turn() === "b" ? "המלך של המאמן בשח." : "אזהרה: המלך שלך בשח!"
    : null;
  const checkedKingSquare = game.isCheck() ? findKingSquare(game, game.turn()) : null;

  return (
    <section className="game-screen">
      <div className="game-heading">
        <button className="back-button" onClick={onBack}><span>→</span> חזרה</button>
        <div><div className="eyebrow"><span className="eyebrow-dot" /> {title}</div><h1>{subtitle}</h1></div>
        {coachMode && <label className="difficulty-select">רמת המאמן<select value={difficulty} onChange={(event) => {
          difficultyRef.current = event.target.value;
          setDifficulty(event.target.value);
        }}>
          {COACH_LEVELS.map((level) => <option key={level.value} value={level.value} disabled={rating < level.minRating}>
            {level.name} {rating < level.minRating ? `· נעול עד ${level.minRating} נק׳` : ""}
          </option>)}
        </select></label>}
      </div>

      {error && <div className="inline-error" role="alert">{error}<button onClick={() => onError("")} aria-label="סגירה">×</button></div>}

      {onlineMode && !room && <div className="online-lobby">
        <div className="lobby-copy"><span className="lobby-icon">♞</span><h2>מוכנים לקרב?</h2><p>פתח חדר פרטי, הצטרף עם קוד או מצא יריב אקראי.</p></div>
        <div className="lobby-actions">
          <button className="primary-button" onClick={createRoom}>יצירת חדר פרטי <span>＋</span></button>
          <button className="secondary-button" onClick={findMatch}>חיפוש יריב <span>⌕</span></button>
          <div className="join-row"><input value={joinCode} onChange={(event) => setJoinCode(event.target.value.toUpperCase())} placeholder="קוד חדר" maxLength={8} /><button className="secondary-button" onClick={() => joinRoom()}>הצטרפות</button></div>
        </div>
      </div>}

      {onlineMode && room && waiting && <div className="waiting-panel"><span className="pulse-dot" /><div><strong>ממתינים ליריב...</strong><p>שלח את קוד החדר לחבר</p></div><code>{roomCode}</code><button className="copy-button" onClick={() => navigator.clipboard?.writeText(roomCode)}>העתקת הקוד</button></div>}

      {(!onlineMode || room) && <div className="play-layout">
        <div className="board-column">
          {coachMode && <EvaluationBar score={evaluation} turn={game.turn()} />}
          {coachMode && <CoachPanel
            key={fen}
            coach={coach}
            thinking={thinking}
            engineState={engineState}
            gameOver={game.isGameOver()}
            speechEnabled={speechEnabled}
            speechSupported={speechSupported}
            onToggleSpeech={() => {
              setSpeechEnabled((enabled) => !enabled);
              if (speechEnabled) window.speechSynthesis?.cancel();
            }}
            onHint={() => requestHint()}
          />}
          {onlineMode && room && <PlayerStrip player={room.players?.find((player) => player.color !== myColor)} fallback="ממתין ליריב" clocks={room.clocks} />}
          {onlineMode && room && <div className="room-caption">חדר <strong>{roomCode}</strong> · {room.turn === myColor ? "התור שלך" : "תור היריב"}</div>}
          {checkmateMessage && <div className="checkmate-banner" role="alert" aria-live="assertive"><span>♚</span><strong>{checkmateMessage}</strong><span>♔</span></div>}
          {checkMessage && <div className="check-warning" role="alert"><span>♔</span>{checkMessage}</div>}
          {promotionRequest && <PromotionPicker
            color={promotionRequest.color}
            onChoose={(piece) => commitMove(promotionRequest.from, promotionRequest.to, piece)}
            onCancel={() => setPromotionRequest(null)}
          />}
          <div className="board-with-evaluation">
            <ChessBoard
              game={game}
              fen={fen}
              selected={selected}
              legalTargets={legalTargets}
              lastMove={lastMove}
              checkedKingSquare={checkedKingSquare}
              onSquareClick={chooseSquare}
              onSquareDrop={handleSquareDrop}
              interactionDisabled={interactionDisabled}
              flipped={blackOrientation}
            />
          </div>
          {coachMode && <button
            className="takeback-button"
            onClick={undoLastTurn}
            disabled={thinking || game.history().length === 0}
            title="בטל את התור האחרון שלך כדי לבחור מהלך אחר"
          >
            <span aria-hidden="true">↶</span> נסה מהלך אחר
          </button>}
          {onlineMode && room && <PlayerStrip player={room.players?.find((player) => player.color === myColor)} fallback={username} clocks={room.clocks} bottom />}
        </div>
        <aside className="side-panel">
          {puzzleMode && <PuzzlePanel puzzle={puzzle} status={puzzleStatus} onNext={loadPuzzle} />}
          {onlineMode && room && <OnlinePanel room={room} waiting={waiting} onResign={resign} socket={socketRef.current} />}
          <MoveList game={game} fen={fen} />
          {coachMode && <div className="coach-footnote"><span>✦</span> המאמן מציע מהלכים ומסביר את הרעיון מאחוריהם.</div>}
        </aside>
      </div>}
    </section>
  );
}

function EvaluationBar({ score, turn }) {
  const whiteScore = score ? score.value * (turn === "w" ? 1 : -1) : 0;
  const whitePercent = !score
    ? 50
    : score.type === "mate"
      ? whiteScore > 0 ? 100 : whiteScore < 0 ? 0 : 50
      : 100 / (1 + Math.exp(-whiteScore / 180));
  const scoreLabel = !score
    ? "—"
    : score.type === "mate"
      ? `${whiteScore > 0 ? "+" : "-"}M${Math.abs(score.value)}`
      : Math.abs(whiteScore) < 5
      ? "0.00"
      : `${whiteScore > 0 ? "+" : ""}${(whiteScore / 100).toFixed(2)}`;

  return <div className="evaluation-meter" role="meter" aria-label="יתרון ללבן" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(whitePercent)}>
    <span className="evaluation-white" style={{ width: `${whitePercent}%` }} />
    <strong className="evaluation-score">{scoreLabel}</strong>
  </div>;
}

function ChessBoard({ game, selected, legalTargets, lastMove, checkedKingSquare, onSquareClick, onSquareDrop, interactionDisabled, flipped }) {
  const board = game.board();
  const ranks = flipped ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const files = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  return (
    <div className="board-frame" aria-label="לוח שחמט">
      <div className="chessboard">
        {ranks.flatMap((rank, rowIndex) => files.map((file, columnIndex) => {
          const square = `${"abcdefgh"[file]}${rank + 1}`;
          const piece = board[7 - rank][file];
          const isTarget = legalTargets.includes(square);
          const isMove = lastMove?.from === square || lastMove?.to === square;
          return <button
            key={square}
            className={`square ${(rank + file) % 2 === 0 ? "dark-square" : "light-square"} ${selected === square ? "selected-square" : ""} ${isMove ? "last-move" : ""} ${checkedKingSquare === square ? "checked-king-square" : ""}`}
            onClick={() => onSquareClick(square)}
            draggable={!interactionDisabled && piece?.color === game.turn()}
            onDragStart={(event) => {
              if (interactionDisabled || piece?.color !== game.turn()) {
                event.preventDefault();
                return;
              }
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", square);
              onSquareClick(square);
            }}
            onDragOver={(event) => {
              if (!interactionDisabled) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              const from = event.dataTransfer.getData("text/plain");
              if (from) onSquareDrop(from, square);
            }}
            aria-label={`${square}${piece ? ` ${piece.color === "w" ? "לבן" : "שחור"} ${piece.type}` : ""}`}
          >
            {piece && <span className={`piece ${piece.color === "w" ? "white-piece" : "black-piece"} ${lastMove?.to === square ? "piece-arrived" : ""}`}>{GLYPHS[piece.color][piece.type]}</span>}
            {isTarget && <span className={`legal-dot ${piece ? "capture-dot" : ""}`} />}
            {columnIndex === 0 && <span className={`coordinate rank-coordinate ${piece?.color === "w" ? "coord-dark" : ""}`}>{rank + 1}</span>}
            {rowIndex === 7 && <span className={`coordinate file-coordinate ${piece?.color === "w" ? "coord-dark" : ""}`}>{"abcdefgh"[file]}</span>}
          </button>;
        }))}
      </div>
      <span className="board-shadow" />
    </div>
  );
}

function PromotionPicker({ color, onChoose, onCancel }) {
  const pieces = [
    ["q", "מלכה"],
    ["r", "צריח"],
    ["b", "רץ"],
    ["n", "פרש"]
  ];
  return <div className="promotion-overlay">
    <section className="promotion-picker" role="dialog" aria-modal="true" aria-label="בחירת כלי לקידום">
      <strong>בחר כלי לקידום</strong>
      <div>{pieces.map(([piece, label]) => <button key={piece} onClick={() => onChoose(piece)} aria-label={label}>{GLYPHS[color][piece]}</button>)}</div>
      <button className="promotion-cancel" onClick={onCancel}>ביטול</button>
    </section>
  </div>;
}

function CoachAvatar() {
  return <svg className="coach-avatar" viewBox="0 0 48 48" role="img" aria-label="מאמן שחמט">
    <circle cx="24" cy="24" r="23" fill="#eaf4ed" />
    <path d="M7 43c2-9 8-14 17-14s15 5 17 14" fill="#28774f" />
    <rect x="19" y="25" width="10" height="9" rx="4" fill="#d8a777" />
    <circle cx="24" cy="18" r="9" fill="#efc49a" />
    <path d="M15 17c0-7 4-11 10-11s9 4 9 10c-4-1-7-3-9-6-2 3-5 5-10 7z" fill="#344338" />
    <path d="M18 18h5m2 0h5m-7 0h2" fill="none" stroke="#344338" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="20.5" cy="18" r="2" fill="none" stroke="#344338" strokeWidth="1.2" />
    <circle cx="27.5" cy="18" r="2" fill="none" stroke="#344338" strokeWidth="1.2" />
    <path d="M22 23c1.2 1 2.8 1 4 0" fill="none" stroke="#9a5d45" strokeWidth="1.2" strokeLinecap="round" />
  </svg>;
}

function CoachPanel({ coach, thinking, engineState, gameOver, speechEnabled, speechSupported, onToggleSpeech, onHint }) {
  return <section className="info-card coach-card">
    <div className="panel-title">
      <CoachAvatar />
      <div><strong>המאמן שלך</strong><small>המהלך הבא שלך, עם הסבר</small></div>
      <span className="online-indicator">● חי</span>
      <button className="coach-voice-toggle" onClick={onToggleSpeech} disabled={!speechSupported} aria-label={!speechSupported ? "קול לא נתמך בדפדפן הזה" : speechEnabled ? "השתקת המאמן" : "הפעלת קול המאמן"}>
        {!speechSupported ? "◌" : speechEnabled ? "🔊" : "🔇"}
      </button>
    </div>
    {coach?.feedback && <div className="move-feedback"><strong>{coach.feedback.label}</strong><small>המהלך הטוב ביותר שלך: {coach.feedback.bestMove}</small><p>{coach.feedback.explanation}</p></div>}
    <div className="coach-content">
      {thinking ? <div className="thinking"><span className="loader" /> בודק את העמדה...</div>
        : engineState === "loading" ? <div className="thinking"><span className="loader" /> טוען את Stockfish...</div>
          : engineState === "error" ? <div className="empty-coach"><span>!</span> מנוע Stockfish לא זמין כרגע.</div>
        : gameOver ? <div className="empty-coach"><span>♔</span> המשחק הסתיים. כל הכבוד!</div>
          : coach ? <>
            <div className="best-move"><small>מה לעשות עכשיו</small><strong>{coach.instruction ?? `שחק ${coach.bestMove?.san ?? "—"}`}</strong></div>
            <div className="coach-reason"><strong>למה?</strong><p>{coach.explanation}</p></div>
            {coach.alternatives?.length > 0 && <details className="coach-alternatives">
              <summary>עוד {coach.alternatives.length} הצעות עם הסבר</summary>
              {coach.alternatives.map((move) => <div className="coach-alternative" key={move.san}><strong>{move.instruction}</strong><span>{move.explanation}</span></div>)}
            </details>}
          </>
            : <div className="empty-coach"><span>✦</span> שחק מהלך כדי לקבל ניתוח, או בקש רמז.</div>}
    </div>
    <button className="coach-hint-button" disabled={thinking || engineState !== "ready" || gameOver} onClick={onHint}><span>✧</span> הצג רעיון למהלך</button>
  </section>;
}

function PuzzlePanel({ puzzle, status, onNext }) {
  const [hintVisible, setHintVisible] = useState(false);
  return <section className="info-card puzzle-card">
    <div className="panel-title"><span className="panel-icon orange-icon">✧</span><div><strong>האתגר שלך</strong><small>חידה {puzzle ? puzzle.id.replaceAll("-", " ") : "..."}</small></div><span className="points-pill">+10 נק׳</span></div>
    <div className="puzzle-prompt"><span className="prompt-label">המטרה</span><p>{puzzle?.goal ?? "טוען חידה..."}</p></div>
    {status && <div className={`puzzle-status ${status.startsWith("מהלך") ? "correct" : "incorrect"}`}>{status}</div>}
    <button className="coach-hint-button" onClick={() => setHintVisible((visible) => !visible)} disabled={!puzzle}>◉ {hintVisible ? "הסתר רמז" : "הצג רמז"}</button>
    {hintVisible && <p className="hint-text">{puzzle?.hint}</p>}
    {status.startsWith("מהלך") && <button className="next-puzzle-button" onClick={onNext}>לחידה הבאה ←</button>}
  </section>;
}

function PlayerStrip({ player, fallback, clocks, bottom = false }) {
  const color = player?.color ?? (bottom ? "w" : "b");
  const seconds = Math.max(0, Math.ceil(clocks?.[color] ?? 600));
  const time = `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
  const label = color === "w" ? "לבן" : "שחור";
  return <div className={`player-strip ${bottom ? "bottom" : ""}`}>
    <span className={`player-avatar ${color === "w" ? "light" : "dark"}`}>{color === "w" ? "♔" : "♚"}</span>
    <div><strong>{player?.username ?? fallback}</strong><small>{label}</small></div>
    <span className="clock">{time}</span>
  </div>;
}

function OnlinePanel({ room, waiting, onResign, socket }) {
  return <section className="info-card online-card">
    <div className="panel-title"><span className="panel-icon blue-icon">♟</span><div><strong>המשחק שלך</strong><small>{waiting ? "ממתינים ליריב" : "משחק בזמן אמת"}</small></div></div>
    <div className="online-detail"><span>קוד חדר</span><strong>{room.code}</strong></div>
    <div className="online-detail"><span>סטטוס</span><strong>{room.gameOver ? "המשחק הסתיים" : waiting ? "ממתינים..." : "מחובר"}</strong></div>
    {!waiting && !room.gameOver && <div className="online-buttons">
      <button onClick={() => {
        if (window.confirm("להציע תיקו ליריב?")) socket?.emit("offer_draw", {}, (result) => { if (result?.error) window.alert(result.error); });
      }}>הצעת תיקו</button>
      <button className="resign-button" onClick={() => { if (window.confirm("לפרוש מהמשחק?")) onResign(); }}>פרישה</button>
    </div>}
    {room.gameOver && <p className="game-result">{room.winner ? `המנצח: ${room.winner}` : "המשחק הסתיים בתיקו"}</p>}
  </section>;
}

function MoveList({ game, fen }) {
  const history = game.history();
  return <section className="moves-card">
    <div className="moves-heading"><strong>רשימת מהלכים</strong><span>{Math.ceil(history.length / 2)} מהלכים</span></div>
    {history.length ? <div className="moves-list">{Array.from({ length: Math.ceil(history.length / 2) }, (_, index) => <div className="move-row" key={`${fen}-${index}`}><span>{index + 1}.</span><strong>{history[index * 2]}</strong><strong>{history[index * 2 + 1] ?? "…"}</strong></div>)}</div> : <div className="no-moves"><span>♙</span><p>המשחק מתחיל כאן.<br />בחר כלי כדי לראות את המהלכים החוקיים.</p></div>}
  </section>;
}
