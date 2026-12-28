import { useState, type PointerEvent } from "react";
import type { CampData, Round, Run, Score } from "@/lib/bootcamp";
import { quiet, topic } from "./Controls";

type Props = {
  data: CampData;
  round: Round;
  scores: Score[];
  clock: number;
  compareId?: number;
  compare: (id?: number) => void;
};

export function elapsed(minutes: number) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return (
    (days ? days + "d " : "") +
    hours +
    ":" +
    String(minutes % 60).padStart(2, "0")
  );
}

// Runs arrive in judge order. Each team advances once per problem, including
// when two teammates earn Accepted within the same minute.
export function firstSolves(runs: Run[], entry: number) {
  const solved = new Map<number, Run>();
  for (const run of runs) {
    if (
      run.entry === entry &&
      !run.upsolve &&
      run.verdict === "OK" &&
      !solved.has(run.problem)
    )
      solved.set(run.problem, run);
  }
  return [...solved.values()];
}

/** Whole-minute marks for the time axis: at most five steps, at round intervals. */
export function ticks(duration: number) {
  const step =
    [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360].find((s) => duration / s <= 5) ??
    Math.ceil(duration / 5);
  return Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step);
}

const primary = "var(--accent)";
const secondary = "var(--chart-5)";
type Series = { name: string; solves: Run[]; color: string };

function Plot({
  lines,
  duration,
  through,
}: {
  lines: Series[];
  duration: number;
  through: number;
}) {
  const [cursor, setCursor] = useState<number>();
  const minute = Math.min(cursor ?? through, through);
  function scrub(e: PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    setCursor(
      Math.max(0, Math.round(((e.clientX - b.left) * duration) / b.width)),
    );
  }
  const max = Math.max(1, ...lines.map((line) => line.solves.length));
  const interval = Math.max(1, Math.ceil(max / 5));
  const ceiling = Math.ceil(max / interval) * interval;
  const x = (m: number) => (100 * m) / duration;
  const y = (n: number) => 100 - (100 * n) / ceiling;
  const values = lines.map(
    (line) => line.solves.filter((s) => s.minutes <= minute).length,
  );
  const aria = lines
    .map((l, i) => l.name + " " + values[i] + " solved")
    .join(", ");
  return (
    <div className="mt-5">
      <div className="mb-7 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        {lines.map((line, i) => (
          <span className="inline-flex min-w-0 items-center gap-2" key={i}>
            <span
              className="w-6 shrink-0 border-t-[3px]"
              style={{
                borderColor: line.color,
                borderStyle: i ? "dashed" : "solid",
              }}
            />
            <span className="truncate">{line.name}</span>
            <strong className="num text-base">{values[i]}</strong>
          </span>
        ))}
        <span className="num ml-auto text-xs text-muted">
          {elapsed(minute)} elapsed
        </span>
      </div>
      <div className="relative mx-7 mb-10 h-56 sm:h-72">
        {Array.from(
          { length: ceiling / interval + 1 },
          (_, i) => i * interval,
        ).map((n) => (
          <div
            key={n}
            className="pointer-events-none absolute inset-x-0 border-t border-line"
            style={{ top: y(n) + "%" }}
          >
            <span className="absolute right-full -translate-y-1/2 pr-2 text-xs tabular-nums text-muted">
              {n}
            </span>
          </div>
        ))}
        {ticks(duration).map((t) => (
          <span
            key={t}
            className="absolute top-full mt-2 -translate-x-1/2 whitespace-nowrap text-xs tabular-nums text-muted"
            style={{ left: x(t) + "%" }}
          >
            {elapsed(t)}
          </span>
        ))}
        <svg
          className="absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          role="img"
          aria-label={
            "Cumulative problems solved over " + elapsed(duration) + ". " + aria
          }
        >
          {lines.map((line, i) => {
            const path =
              "M0 100 " +
              line.solves
                .map((s, j) => "H" + x(s.minutes) + "V" + y(j + 1))
                .join(" ") +
              "H" +
              x(through);
            return (
              <g key={i}>
                {!i && (
                  <path
                    d={path + " V100 H0 Z"}
                    fill={line.color}
                    opacity=".07"
                  />
                )}
                <path
                  d={path}
                  fill="none"
                  stroke={line.color}
                  strokeWidth={2.5}
                  strokeDasharray={i ? "6 3" : undefined}
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
        </svg>
        {cursor !== undefined && (
          <div
            className="absolute inset-y-0 border-l border-dashed border-muted"
            style={{ left: x(minute) + "%" }}
          />
        )}
        {lines.map((line, i) => (
          <span
            key={i}
            style={{
              left: x(minute) + "%",
              top: y(values[i]) + "%",
              background: line.color,
            }}
            className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card"
          />
        ))}
        <div
          role="slider"
          tabIndex={0}
          aria-label="Elapsed contest time in minutes"
          aria-valuemin={0}
          aria-valuemax={through}
          aria-valuenow={minute}
          aria-valuetext={elapsed(minute) + ", " + aria}
          className="absolute inset-0 cursor-crosshair touch-pan-y focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          onPointerMove={scrub}
          onPointerDown={scrub}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setCursor(undefined);
          }}
          onBlur={() => setCursor(undefined)}
          onKeyDown={(e) => {
            const step = 1;
            const positions: Record<string, number> = {
              Home: 0,
              End: through,
              ArrowRight: minute + step,
              ArrowLeft: minute - step,
              ArrowUp: minute + step,
              ArrowDown: minute - step,
            };
            if (e.key === "Escape") setCursor(undefined);
            if (Object.hasOwn(positions, e.key)) {
              e.preventDefault();
              setCursor(Math.min(through, Math.max(0, positions[e.key])));
            }
          }}
        />
      </div>
    </div>
  );
}

export function Insights({
  data,
  round,
  scores,
  clock,
  compareId,
  compare,
}: Props) {
  const [filter, setFilter] = useState("");
  const mine = scores.find((s) => s.mine);
  const base = mine ?? scores[0];
  if (!base)
    return (
      <p className="py-8 text-muted">
        {round.mode === "sprint"
          ? "No registered teams in this round."
          : "No submissions in this round yet."}
      </p>
    );
  const rival = scores.find((s) => s.id === compareId && s.id !== base.id);
  const duration = Math.round(
    (+new Date(round.ends) - +new Date(round.starts)) / 60000,
  );

  const through = Math.min(
    duration,
    Math.max(0, Math.floor((clock - +new Date(round.starts)) / 60000)),
  );
  const entries = rival ? [base, rival] : [base];
  const lines = entries.map((s, i) => ({
    name: s.name,
    color: i ? secondary : primary,
    solves: firstSolves(data.runs, s.id).filter((r) => r.minutes <= through),
  }));
  const candidates = scores.filter((s) => s.id !== base.id);
  const visible = candidates.filter((s) =>
    s.name.toLowerCase().includes(filter.toLowerCase()),
  );
  const players = data.players.filter((p) => p.entry === base.id);
  const primaryRuns = data.runs.filter(
    (r) => r.entry === base.id && !r.upsolve && r.minutes <= through,
  );
  const solved = lines[0].solves;
  const firstAttempts = new Map<number, Run>();
  for (const r of primaryRuns)
    if (!firstAttempts.has(r.problem)) firstAttempts.set(r.problem, r);
  const clean = solved.filter((r) => firstAttempts.get(r.problem) === r).length;
  const handoffs = solved.filter(
    (r) => firstAttempts.get(r.problem)?.player !== r.player,
  ).length;
  const marathon = round.mode === "marathon";
  return (
    <section className="space-y-7">
      <div className="rounded-xl border border-line bg-card p-4 sm:p-6">
        {marathon ? (
          <>
            <h2 className="text-lg font-semibold">Solves by topic</h2>
            <div className="my-5 space-y-5">
              {round.topics.map((t) => {
                const ids = new Set(
                  data.problems.filter((p) => p.topic === t).map((p) => p.id),
                );
                return (
                  <div key={t}>
                    <h3 className="mb-1 font-medium">{topic(t)}</h3>
                    {lines.map((line, i) => {
                      const n = line.solves.filter((r) =>
                        ids.has(r.problem),
                      ).length;
                      return (
                        <div key={i} className="flex items-center gap-3 py-1.5">
                          <span className="w-24 truncate text-xs text-muted sm:w-44 sm:text-sm">
                            {line.name}
                          </span>
                          <span className="h-2 flex-1 rounded bg-line">
                            <span
                              className="block h-full rounded"
                              style={{
                                width: (100 * n) / Math.max(1, ids.size) + "%",
                                background: line.color,
                              }}
                            />
                          </span>
                          <span className="num w-16 text-right">
                            {n} / {ids.size}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <h2 className="text-lg font-semibold">Problems solved over time</h2>
            <Plot lines={lines} duration={duration} through={through} />
          </>
        )}
        {candidates.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <span className="mr-1 font-medium">Compare with</span>
            {candidates.length > 6 && (
              <input
                className="rounded-lg border border-line bg-page px-3 py-2"
                type="search"
                aria-label="Find competitor"
                placeholder="Search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
            <div className="flex max-h-28 flex-wrap gap-2 overflow-auto [overflow-wrap:anywhere]">
              {visible.map((s) => (
                <button
                  key={s.id}
                  aria-pressed={rival?.id === s.id}
                  onClick={() => compare(s === rival ? undefined : s.id)}
                  className={
                    quiet +
                    " aria-pressed:border-accent aria-pressed:bg-accent-soft"
                  }
                >
                  {s.name}
                  {s === rival ? " ×" : ""}
                </button>
              ))}
              {!visible.length && <span>No matches</span>}
            </div>
          </div>
        )}
      </div>
      <div className="grid gap-8 sm:grid-cols-2">
        <div>
          <h3 className="mb-3 font-semibold">{base.name}</h3>
          {players.map((p) => (
            <div
              className="flex items-center justify-between gap-3 border-t border-line py-3"
              key={p.player}
            >
              <span className="truncate">{p.name}</span>
              <span className="shrink-0 tabular-nums">
                {solved.filter((r) => r.player === p.player).length} solved
              </span>
            </div>
          ))}
          <p className="text-xs text-muted">
            {clean} on the first try
            {players.length > 1 &&
              " · " + handoffs + " after a teammate’s attempt"}
          </p>
        </div>

        <div>
          <h3 className="mb-3 font-semibold">
            {marathon ? "Weekly result" : "First acceptance"}
          </h3>
          {entries.map((entry, i) => (
            <div
              key={entry.id}
              className="flex justify-between gap-3 border-t border-line py-3"
            >
              <span className="truncate">{entry.name}</span>
              <span className="shrink-0 tabular-nums">
                {marathon
                  ? "#" +
                    entry.place +
                    " · " +
                    entry.solves +
                    " solved" +
                    (data.now >= +new Date(round.ends)
                      ? " · " + entry.points + " league pts"
                      : "")
                  : lines[i].solves.length
                    ? elapsed(lines[i].solves[0].minutes)
                    : "No solves"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
