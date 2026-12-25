/*
  ICPC scoring for virtual contests: most problems solved, then least penalty.
  Penalty is the minute of each accepted answer, plus 20 for every rejected try
  before it. Compile errors are free, and problems never solved cost nothing.
*/

export type Verdict = { problem: number; verdict: string; at_s: number };
export type Entry = { id: number; runs: Verdict[] };
/** One problem on the scoreboard. `minute` is null while it is unsolved. */
export type Cell = { minute: number | null; rejected: number };

const REJECTED = new Set([
  "WRONG_ANSWER",
  "TIME_LIMIT_EXCEEDED",
  "MEMORY_LIMIT_EXCEEDED",
  "RUNTIME_ERROR",
  "OUTPUT_LIMIT_EXCEEDED",
  "PRESENTATION_ERROR",
]);
const REJECTED_MINUTES = 20;

function score(runs: Verdict[]) {
  const cells: Record<number, Cell> = {};
  for (const run of [...runs].sort((a, b) => a.at_s - b.at_s)) {
    const accepted = run.verdict === "OK";
    if (!accepted && !REJECTED.has(run.verdict)) continue;
    const cell = (cells[run.problem] ??= { minute: null, rejected: 0 });
    if (cell.minute != null) continue;
    if (accepted) cell.minute = Math.floor(run.at_s / 60);
    else cell.rejected++;
  }
  const solved = Object.values(cells).filter((c) => c.minute != null);
  return {
    cells,
    solved: solved.length,
    penalty: solved.reduce((sum, c) => sum + c.minute! + REJECTED_MINUTES * c.rejected, 0),
    last: Math.max(0, ...solved.map((c) => c.minute!)),
  };
}

/** Scored and sorted, best first. Entrants level on every tiebreak share a place. */
export function rank<T extends Entry>(entries: T[]) {
  const rows = entries
    .map(({ runs, ...entry }) => ({ ...entry, ...score(runs), place: 1 }))
    .sort((a, b) => b.solved - a.solved || a.penalty - b.penalty || a.last - b.last);
  rows.forEach((row, i) => {
    const above = rows[i - 1];
    const level =
      above &&
      above.solved === row.solved &&
      above.penalty === row.penalty &&
      above.last === row.last;
    row.place = level ? above.place : i + 1;
  });
  return rows;
}
