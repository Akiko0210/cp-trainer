import type { Problem, Run, Score } from "@/lib/bootcamp";

// The round payload already contains attempts for all registered teams.
// A problem contributes at most once to an entry, even across teammates.
export function topicStandings(
  tag: string,
  problems: Problem[],
  runs: Run[],
  scores: Score[],
) {
  const ids = new Set(problems.filter((p) => p.topic === tag).map((p) => p.id));
  const entries = new Map<number, Set<number>>();
  for (const run of runs) {
    if (run.upsolve || run.verdict !== "OK" || !ids.has(run.problem)) continue;
    const solved = entries.get(run.entry) ?? new Set<number>();
    solved.add(run.problem);
    entries.set(run.entry, solved);
  }
  const rows = scores
    .map(({ id, name, mine }) => ({
      id,
      name,
      mine,
      solves: entries.get(id)?.size ?? 0,
      place: 0,
    }))
    .sort((a, b) => b.solves - a.solves || a.name.localeCompare(b.name, "en"));
  // Match the marathon's competition ranking (1, 1, 3).
  for (const [i, row] of rows.entries()) {
    row.place =
      i > 0 && rows[i - 1].solves === row.solves ? rows[i - 1].place : i + 1;
  }
  return { rows, total: ids.size };
}
