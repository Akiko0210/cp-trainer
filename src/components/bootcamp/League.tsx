import Link from "next/link";
import { useState } from "react";
import type { CampData, Round, Score } from "@/lib/bootcamp";

const modes = {
  all: "All",
  sprint: "Sprint",
  marathon: "Marathon",
  icpc: "ICPC",
};
type Mode = keyof typeof modes;
type Result = { round: Round; score: Score };
type Entry = {
  id: number;
  name: string;
  results: Result[];
  total: number;
  wins: number;
  solves: number;
};

function standings(data: CampData, mode: Mode) {
  const rounds = new Map(
    data.rounds
      .filter(
        (r) =>
          r.mode !== "solo" &&
          (mode === "all" || r.mode === mode) &&
          +new Date(r.ends) <= data.now,
      )
      .map((r) => [r.id, r]),
  );
  const teams = new Map<number, Entry>();
  function addTeam(id: number, name: string) {
    const team: Entry = { id, name, results: [], total: 0, wins: 0, solves: 0 };
    teams.set(id, team);
    return team;
  }
  for (const team of data.teams) addTeam(team.id, team.name);
  for (const score of data.scores) {
    const round = rounds.get(score.round_id);
    if (!round || !score.team_id) continue;
    // Keep past competitors in the league even after a roster disbands.
    const team = teams.get(score.team_id) ?? addTeam(score.team_id, score.name);
    team.results.push({ round, score });
    team.total += score.points;
    team.solves += score.solves;
    if (score.place === 1 && score.points > 0) team.wins++;
  }
  const sorted = [...teams.values()].sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name, "en"),
  );
  let place = 0;
  return sorted.map((team, i) => {
    if (team.total !== sorted[i - 1]?.total) place = i + 1;
    const tied = place !== i + 1 || team.total === sorted[i + 1]?.total;
    return { ...team, place, tied };
  });
}

function Results({ team }: { team: Entry }) {
  const results = [...team.results].sort(
    (a, b) => +new Date(b.round.ends) - +new Date(a.round.ends),
  );
  return (
    <section id="league-results" aria-label="Round breakdown" className="mt-8">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-lg font-semibold [overflow-wrap:anywhere]">
          {team.name} <span className="text-muted">·</span> Round results
        </h3>
        <span className="num text-sm font-medium">{team.total} pts</span>
      </div>
      {!results.length ? (
        <p className="text-muted">
          This team hasn’t played a finished round in this view.
        </p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {results.map(({ round, score }) => {
            const sprint = round.mode === "sprint";
            const n = sprint ? score.firsts : score.solves;
            const result = sprint
              ? n + (n === 1 ? " claim" : " claims")
              : n + " / " + round.count + " solved";
            return (
              <li key={score.id}>
                <Link
                  href={"/guild/rounds/" + round.id + "?view=standings"}
                  className="group grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-1 py-3 hover:bg-card sm:grid-cols-[minmax(0,1fr)_8rem_5rem_5rem] sm:px-4"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium group-hover:text-accent-dk">
                      {round.title}{" "}
                      <span aria-hidden className="text-muted">
                        →
                      </span>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">
                      {round.mode === "solo" ? "" : modes[round.mode]}
                      <span className="sm:hidden"> · {result}</span>
                    </span>
                  </span>
                  <span className="hidden text-right text-muted sm:block">
                    {result}
                  </span>
                  <span className="num text-right">#{score.place}</span>
                  <span className="num text-right font-semibold text-accent-dk">
                    +{score.points} pts
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function League({
  data,
  teamId,
}: {
  data: CampData;
  teamId: number | null;
}) {
  const [mode, setMode] = useState<Mode>("all");
  const [selected, setSelected] = useState(teamId);
  const [scoring, setScoring] = useState(false);
  const rows = standings(data, mode);
  const current = rows.find((t) => t.id === selected) ?? rows[0];
  const anyResults = rows.some((t) => t.results.length);
  return (
    <section aria-label="Team league">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex gap-0.5 rounded-lg border border-line bg-card p-1"
          role="group"
          aria-label="Round format"
        >
          {(Object.keys(modes) as Mode[]).map((m) => (
            <button
              type="button"
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-muted hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-accent-dk sm:px-4 sm:text-sm"
              key={m}
              aria-pressed={m === mode}
              onClick={() => setMode(m)}
            >
              {modes[m]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="py-1 text-xs font-medium text-accent-dk hover:underline sm:text-sm"
          aria-expanded={scoring}
          aria-controls="league-scoring"
          onClick={() => setScoring(!scoring)}
        >
          {scoring ? "Hide scoring" : "How points work"}
        </button>
      </div>
      <p
        hidden={!scoring}
        id="league-scoring"
        className="mb-4 rounded-lg bg-card p-3 leading-relaxed text-muted"
      >
        Each finished team round awards 10 points for first, 7 for second, 5 for
        third and 2 for other scoring teams. A team with no solves or no sprint
        claims earns 0. Tied teams share a place and points.
      </p>
      {!anyResults ? (
        <p className="border-y border-line py-10 text-center text-muted">
          {mode === "all"
            ? "No completed team rounds yet."
            : "No completed " + modes[mode] + " rounds yet."}
        </p>
      ) : (
        <>
          <div className="overflow-hidden rounded-xl border border-line bg-card">
            <table
              aria-label="League standings"
              className="w-full text-right text-sm tabular-nums"
            >
              <thead className="text-xs text-muted">
                <tr className="[&>th]:px-2 [&>th]:py-3 [&>th]:font-medium sm:[&>th]:px-4">
                  <th scope="col" className="text-left">
                    Rank
                  </th>
                  <th scope="col" className="text-left">
                    Team
                  </th>
                  <th scope="col" className="hidden sm:table-cell">
                    Rounds
                  </th>
                  <th scope="col" className="hidden sm:table-cell">
                    Wins
                  </th>
                  <th scope="col" className="hidden sm:table-cell">
                    Solved
                  </th>
                  <th scope="col">Points</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr
                    key={t.id}
                    className={
                      "relative border-t border-line [&>td]:px-2 [&>td]:py-3 sm:[&>td]:px-4 " +
                      (current === t ? "bg-accent-soft" : "hover:bg-card-2")
                    }
                  >
                    <td className="text-left">
                      <span className="num font-medium">
                        {t.total ? "#" + t.place : "—"}
                      </span>
                      {t.tied && t.total > 0 && (
                        <span className="block text-xs text-muted sm:ml-2 sm:inline">
                          Tied
                        </span>
                      )}
                    </td>
                    <th
                      scope="row"
                      className="min-w-0 px-2 py-3 text-left font-medium sm:px-4"
                    >
                      <button
                        type="button"
                        aria-controls="league-results"
                        aria-pressed={current === t}
                        onClick={() => setSelected(t.id)}
                        className="text-left font-semibold after:absolute after:inset-0 aria-pressed:text-accent-dk [overflow-wrap:anywhere]"
                      >
                        {t.name}
                        {t.id === teamId && (
                          <span className="ml-2 text-xs font-medium text-accent-dk">
                            You
                          </span>
                        )}
                      </button>
                      <span className="mt-1 block text-xs font-normal text-muted sm:hidden">
                        {t.results.length}{" "}
                        {t.results.length === 1 ? "round" : "rounds"} · {t.wins}{" "}
                        {t.wins === 1 ? "win" : "wins"} · {t.solves} solved
                      </span>
                    </th>
                    <td className="hidden sm:table-cell">{t.results.length}</td>
                    <td className="hidden sm:table-cell">{t.wins}</td>
                    <td className="hidden sm:table-cell">{t.solves}</td>
                    <td className="num text-base font-semibold">{t.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Results team={current} />
        </>
      )}
    </section>
  );
}
