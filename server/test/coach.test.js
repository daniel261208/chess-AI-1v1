import test from "node:test";
import assert from "node:assert/strict";
import { analyzePosition } from "../src/coach.js";

test("coach suggests a legal move and returns up to two alternatives", () => {
  const result = analyzePosition("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "easy");
  assert.ok(result.bestMove?.from);
  assert.ok(result.bestMove?.to);
  assert.ok(result.alternatives.length <= 2);
  assert.equal(typeof result.explanation, "string");
});

test("coach rejects invalid positions and difficulty values", () => {
  assert.throws(() => analyzePosition("not-a-fen", "easy"));
  assert.throws(() => analyzePosition("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "expert"), /Difficulty/);
});
