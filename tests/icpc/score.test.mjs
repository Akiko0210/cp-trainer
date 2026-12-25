/* ICPC scoring on its own: no database. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rank } from "../../src/lib/contest-score.ts";

const run = (problem, verdict, minute, second = 0) => ({ problem, verdict, at_s: minute * 60 + second });
const only = (...runs) => rank([{ id: 1, runs }])[0];

describe("scoring one contestant", () => {
  test("penalty is the minute, plus 20 per rejected try before the solve", () => {
    const r = only(run(1, "WRONG_ANSWER", 10), run(1, "TIME_LIMIT_EXCEEDED", 20), run(1, "OK", 30, 59));
    assert.deepEqual([r.solved, r.penalty], [1, 70]);
    assert.deepEqual(r.cells[1], { minute: 30, rejected: 2 });
  });
  test("every kind of rejection costs, but a compile error or judge failure does not", () => {
    for (const v of ["WRONG_ANSWER", "TIME_LIMIT_EXCEEDED", "MEMORY_LIMIT_EXCEEDED", "RUNTIME_ERROR", "OUTPUT_LIMIT_EXCEEDED", "PRESENTATION_ERROR"])
      assert.equal(only(run(1, v, 1), run(1, "OK", 5)).penalty, 25, v);
    for (const v of ["COMPILATION_ERROR", "SKIPPED", "TESTING"]) {
      assert.equal(only(run(1, v, 1), run(1, "OK", 5)).penalty, 5, v);
      assert.deepEqual(only(run(1, v, 1)).cells, {}, v);
    }
  });
  test("tries on a problem never solved show but cost nothing", () => {
    const r = only(run(1, "OK", 5), run(2, "WRONG_ANSWER", 6), run(2, "WRONG_ANSWER", 7));
    assert.deepEqual([r.solved, r.penalty], [1, 5]);
    assert.deepEqual(r.cells[2], { minute: null, rejected: 2 });
  });
  test("nothing after the first accept counts, whatever order runs arrive in", () => {
    const r = only(run(1, "OK", 40), run(1, "WRONG_ANSWER", 30), run(1, "OK", 20), run(1, "WRONG_ANSWER", 10));
    assert.deepEqual(r.cells[1], { minute: 20, rejected: 1 });
    assert.equal(r.penalty, 40);
  });
  test("a contest with no submissions scores zero", () => {
    assert.deepEqual([only().solved, only().penalty, only().place], [0, 0, 1]);
  });
});

describe("ranking", () => {
  const places = (...entries) => rank(entries.map((runs, i) => ({ id: i + 1, runs }))).map((r) => [r.id, r.place]);
  test("more solves beat a smaller penalty", () => {
    assert.deepEqual(places([run(1, "OK", 1)], [run(1, "OK", 200), run(2, "OK", 250)]), [[2, 1], [1, 2]]);
  });
  test("then lower penalty, then the earlier last solve", () => {
    assert.deepEqual(places([run(1, "OK", 50)], [run(1, "OK", 40)]), [[2, 1], [1, 2]]);
    assert.deepEqual(places([run(1, "OK", 10), run(2, "OK", 50)], [run(1, "OK", 20), run(2, "OK", 40)]), [[2, 1], [1, 2]]);
  });
  test("a full tie shares the place and skips the next", () => {
    const same = [run(1, "OK", 10)];
    assert.deepEqual(places(same, same, []), [[1, 1], [2, 1], [3, 3]]);
  });
  test("runs are not passed on to the page", () => {
    assert.equal("runs" in only(run(1, "OK", 1)), false);
  });
});
