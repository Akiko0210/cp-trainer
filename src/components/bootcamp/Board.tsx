import { useState } from "react";
import type { CampData, Problem, Round, Score, Run } from "@/lib/bootcamp";
import { box, label, quiet, topic, field } from "./Controls";

type Props = { data: CampData; round: Round; scores: Score[] };
function indexResults(runs: Run[]) {
  const result = new Map<
    number,
    { winner?: Run; solved: Set<number>; attempts: Run[] }
  >();
  for (const run of runs) {
    let row = result.get(run.problem);
    if (!row) {
      row = { solved: new Set(), attempts: [] };
      result.set(run.problem, row);
    }
    row.attempts.push(run);
    if (run.verdict === "OK" && !run.upsolve) {
      row.winner ??= run;
      row.solved.add(run.entry);
    }
  }
  return result;
}

export function problemLink(p: Problem, round: Round, registered: boolean) {
  if (round.judge === "cf") return p.url;
  return (
    "/icpc/kattis?problem=" +
    encodeURIComponent(p.url) +
    (registered ? "&round=" + round.id : "")
  );
}

export function Board({
  data,
  round,
  scores,
  inspect,
}: Props & { inspect: (id: number) => void }) {
  const [lane, setLane] = useState("");
  const [open, setOpen] = useState(false);
  const byProblem = indexResults(data.runs);
  const mine = scores.find((s) => s.mine);
  const sprint = round.mode === "sprint";
  const marathon = round.mode === "marathon";
  const closed = +new Date(round.ends) <= data.now;
  const rows = data.problems.map((p) => {
    const info = byProblem.get(p.id);
    const won = scores.find((s) => s.id === info?.winner?.entry);
    const tried = info?.attempts.filter((a) => a.entry === mine?.id) ?? [];
    const solved = !!mine && info?.solved.has(mine.id);
    const up = tried.some((a) => a.upsolve && a.verdict === "OK");
    return {
      p,
      won,
      solved,
      up,
      last: tried.at(-1),
      count: info?.solved.size ?? 0,
    };
  });
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(18rem,1fr)]">
      <div className={box}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-lg font-semibold">Problems</h3>
          <button
            className={quiet + " aria-pressed:bg-accent-soft"}
            aria-pressed={open}
            onClick={() => setOpen(!open)}
          >
            {sprint && !closed ? "Unclaimed" : "Unsolved"}
          </button>
        </div>
        {marathon && (
          <div className="mb-3 grid gap-2 sm:grid-cols-3">
            {round.topics.map((t) => {
              const problems = rows.filter((r) => r.p.topic === t);
              const n = problems.filter((r) => r.solved).length;
              return (
                <button
                  key={t}
                  className={
                    quiet +
                    " text-left aria-pressed:border-accent aria-pressed:bg-accent-soft"
                  }
                  onClick={() => setLane(lane === t ? "" : t)}
                  aria-pressed={lane === t}
                >
                  {topic(t)}
                  <span className="num block text-xs text-muted">
                    {mine ? n + " / " : ""}
                    {problems.length}
                  </span>
                  <div className="mt-2 flex gap-0.5">
                    {problems.map((r) => (
                      <i
                        key={r.p.id}
                        className={
                          "h-2 flex-1 rounded-sm " +
                          (r.solved
                            ? "bg-ac"
                            : r.last
                              ? "bg-accent"
                              : "bg-line")
                        }
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {lane && (
          <button
            className="mb-2 text-xs text-accent-dk"
            onClick={() => setLane("")}
          >
            Show all topics ×
          </button>
        )}
        <div className="max-h-[34rem] overflow-y-auto">
          {rows
            .filter(
              (r) =>
                (!lane || lane === r.p.topic) &&
                (!open || !(sprint && !closed ? r.won : r.solved || r.up)),
            )
            .map(({ p, won, solved, up, last, count }) => (
              <a
                key={p.id}
                className="flex items-center gap-3 border-t border-line py-3 hover:bg-card-2"
                href={problemLink(
                  p,
                  round,
                  !!mine && data.now < +new Date(round.ends) + 604800000,
                )}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="num text-muted">
                  {String(p.pos).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate font-medium">
                    {p.title} ↗
                  </strong>
                  <span className="text-xs text-muted">
                    {marathon && topic(p.topic) + " · "}
                    {p.rating && p.rating + " · "}
                    {sprint
                      ? won
                        ? "Point · " + won.name
                        : "Unclaimed"
                      : count + " solved"}
                  </span>
                </span>
                {solved || up ? (
                  <span className="text-xs font-semibold text-ac">
                    {solved ? "AC" : "Upsolved"}
                  </span>
                ) : last ? (
                  <span className="text-xs text-accent-dk">
                    {last.verdict === "TESTING" ? "Judging" : "Retry"}
                  </span>
                ) : null}
              </a>
            ))}
          <p className="hidden py-5 text-muted only:block">
            No problems match this filter.
          </p>
        </div>
      </div>
      <div className={box}>
        <h3 className="mb-3 text-lg font-semibold">Leaderboard</h3>
        <div className={label + " flex justify-between pb-2"}>
          <span>{round.mode === "solo" ? "Player" : "Team"}</span>
          {sprint ? "Points" : marathon ? "Solves" : "Solved · penalty"}
        </div>
        {scores.map((s) => (
          <button
            key={s.id}
            onClick={() => inspect(s.id)}
            className={
              "flex w-full items-center gap-2 rounded-lg p-2 text-left hover:bg-card-2 " +
              (s.mine ? "bg-accent-soft" : "")
            }
          >
            <span className="num w-6 text-muted">{s.place}</span>
            <span className="flex-1 truncate font-medium">
              {s.name}
              {s.mine && " · you"}
            </span>
            <span className="num">
              {sprint
                ? s.firsts
                : marathon
                  ? s.solves
                  : s.solves + " · " + s.penalty}
            </span>{" "}
            ↗
          </button>
        ))}
        <p className="mt-3 text-xs text-muted">
          {scores.length
            ? "Select a row to explore the round."
            : "No registered entries."}{" "}
          {sprint && "Claims can change when an earlier submission syncs."}
        </p>
      </div>
    </div>
  );
}

export function Insights({
  data,
  scores,
  round,
  entry,
  select,
}: Props & { entry?: number; select: (id: number) => void }) {
  const current =
    scores.find((s) => s.id === entry) ??
    scores.find((s) => s.mine) ??
    scores[0];
  if (!current || !data.problems.length)
    return (
      <div className={box}>Insights unlock once a registered round starts.</div>
    );
  const byProblem = indexResults(data.runs);
  const players = data.players.filter((p) => p.entry === current.id);
  const all = data.problems.map((p) => {
    const info = byProblem.get(p.id);
    const runs = info?.attempts.filter((a) => a.entry === current.id) ?? [];
    const live = runs.filter((a) => !a.upsolve);
    const ac = live.find((a) => a.verdict === "OK");
    const before = ac ? live.slice(0, live.indexOf(ac)) : live;
    return {
      p,
      runs,
      ac,
      before,
      up: runs.some((a) => a.upsolve && a.verdict === "OK"),
      count: info?.solved.size ?? 0,
    };
  });
  const solved = all.filter((r) => r.ac);
  const practice = all
    .filter((r) => !r.ac && !r.up)
    .sort((a, b) => b.count - a.count || b.before.length - a.before.length);
  const handoffs = solved.filter((r) =>
    r.before.some((a) => a.player !== r.ac?.player),
  );
  const duration = (+new Date(round.ends) - +new Date(round.starts)) / 60000;
  const splits = Array.from(
    { length: 6 },
    (_, i) =>
      solved.filter((r) => Math.floor((r.ac!.minutes * 6) / duration) === i)
        .length,
  );
  const mine = scores.some((s) => s.mine);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-lg font-semibold">Round review</h2>
        <select
          aria-label="Review entrant"
          className={field + " max-w-xs"}
          value={current.id}
          onChange={(e) => select(+e.target.value)}
        >
          {scores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [
            "First solve",
            current.opening === null ? "—" : current.opening + "m",
          ],
          [
            "First try",
            solved.filter((r) => !r.before.length).length +
              " / " +
              solved.length,
          ],
          ["First in field", current.firsts],
          ["Upsolved", all.filter((r) => !r.ac && r.up).length],
        ].map(([k, v]) => (
          <div className={box} key={k}>
            <div className={label}>{k}</div>
            <div className="num mt-1 text-2xl">{v}</div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className={box}>
          <h3 className="font-semibold">Solve rhythm</h3>
          <div className="my-3 flex items-end gap-2">
            {splits.map((n, i) => (
              <div key={i} className="num flex-1 text-center text-xs">
                {n}
                <div
                  className="mt-1 rounded-t-md bg-accent"
                  style={{ height: 2 + (72 * n) / Math.max(...splits, 1) }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-xs text-muted">
            <span>Start</span>
            <span>{duration / 6} min per bar</span>
            <span>Finish</span>
          </div>
        </div>
        <div className={box}>
          <h3 className="mb-2 font-semibold">Teamwork</h3>
          {players.map((p) => (
            <div key={p.player} className="flex justify-between gap-2 py-1">
              <span className="truncate">{p.name}</span>
              <span className="shrink-0 text-muted">
                {solved.filter((r) => r.ac?.player === p.player).length} solves
                ·{" "}
                {
                  all.filter(
                    (r) =>
                      r.before.some((a) => a.player === p.player) ||
                      r.ac?.player === p.player,
                  ).length
                }{" "}
                tried
              </span>
            </div>
          ))}
          <p className="mt-3 text-xs text-muted">
            {handoffs.length} solves followed a teammate’s attempt. This
            measures submissions only. Planning and debugging together matter
            too.
          </p>
        </div>
      </div>
      {round.mode === "marathon" && (
        <div className={box}>
          <h3 className="font-semibold">Topic coverage</h3>
          {round.topics.map((t) => {
            const group = all.filter((r) => r.p.topic === t);
            const avg = group.reduce((s, r) => s + r.count, 0) / scores.length;
            const count = group.filter((r) => r.ac).length;
            return (
              <div className="my-3" key={t}>
                <div className="flex justify-between">
                  {topic(t)}
                  <span>
                    {count} / {group.length} · field {avg.toFixed(1)}
                  </span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-line">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: (count * 100) / group.length + "%" }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className={box}>
        <h3 className="font-semibold">Next practice</h3>
        <p className="mb-2 text-muted">
          Unsolved problems other entrants cleared most often. Retry within
          seven days after the round to record an upsolve.
        </p>
        {practice.slice(0, 3).map(({ p, count }) => (
          <a
            key={p.id}
            className="flex justify-between gap-2 py-1 text-accent-dk"
            href={problemLink(
              p,
              round,
              mine && data.now < +new Date(round.ends) + 604800000,
            )}
            target="_blank"
            rel="noreferrer"
          >
            {p.title} ↗<span className="text-muted">{count} solved</span>
          </a>
        ))}
        {!practice.length && "All problems covered."}
      </div>
      <div className={box}>
        <h3 className="mb-2 font-semibold">Attempt timeline</h3>
        {all
          .filter((r) => r.runs.length)
          .map(({ p, runs }) => (
            <details key={p.id} className="border-t border-line py-2">
              <summary className="cursor-pointer">
                {p.title} · {runs.length} attempts
              </summary>
              {runs.map((a, i) => (
                <p key={i} className="py-1 text-xs text-muted">
                  {a.upsolve ? "Practice" : "+" + a.minutes + "m"} · {a.member}{" "}
                  · {a.verdict.replaceAll("_", " ")}
                </p>
              ))}
            </details>
          ))}
        {!all.some((r) => r.runs.length) && "No attempts recorded yet."}
      </div>
    </div>
  );
}
