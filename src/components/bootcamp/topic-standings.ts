import type { Problem, Run, Score } from "@/lib/bootcamp";

// What each entry has solved in the round, and when it got there: the position
// of its last counted solve. The payload lists runs in the judge's order, which
// also settles equal timestamps. In a sprint only the first solve counts.
function progress(runs: Run[], counts: (run: Run) => boolean, sprint = false) {
  const entries = new Map<number, { solved: Set<number>; at: number }>();
  const claimed = new Set<number>();
  for (const [at, run] of runs.entries()) {
    if (run.upsolve || run.verdict !== "OK" || !counts(run)) continue;
    if (sprint && claimed.has(run.problem)) continue;
    claimed.add(run.problem);
    const entry = entries.get(run.entry) ?? { solved: new Set<number>(), at };
    if (!entry.solved.has(run.problem)) {
      entry.solved.add(run.problem);
      entry.at = at;
    }
    entries.set(run.entry, entry);
  }
  return entries;
}

/** Tied entries keep their shared place, listed by who got there first. */
export function inOrder(scores: Score[], runs: Run[], sprint = false) {
  const entries = progress(runs, () => true, sprint);
  const at = (s: Score) => entries.get(s.id)?.at ?? runs.length;
  return [...scores].sort(
    (a, b) => a.place - b.place || at(a) - at(b) || a.name.localeCompare(b.name, "en"),
  );
}

// The round payload already contains attempts for all listed teams.
// A problem contributes at most once to an entry, even across teammates.
export function topicStandings(
  tag: string,
  problems: Problem[],
  runs: Run[],
  scores: Score[],
) {
  const ids = new Set(problems.filter((p) => p.topic === tag).map((p) => p.id));
  const entries = progress(runs, (run) => ids.has(run.problem));
  const at = (id: number) => entries.get(id)?.at ?? runs.length;
  const rows = scores
    .map(({ id, name, mine }) => ({
      id,
      name,
      mine,
      solves: entries.get(id)?.solved.size ?? 0,
      place: 0,
    }))
    .sort(
      (a, b) =>
        b.solves - a.solves || at(a.id) - at(b.id) || a.name.localeCompare(b.name, "en"),
    );
  // Match the marathon's competition ranking (1, 1, 3).
  for (const [i, row] of rows.entries()) {
    row.place =
      i > 0 && rows[i - 1].solves === row.solves ? rows[i - 1].place : i + 1;
  }
  return { rows, total: ids.size };
}
