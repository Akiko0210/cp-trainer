import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Medal, Crown } from "../guild-ui";
import { useGuildLive } from "../GuildLive";
import { guildHue, guildMonogram } from "@/lib/guild-brand";
import styles from "./League.module.css";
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
  roster: string[];
  total: number;
  wins: number;
  solves: number;
};

export function standings(data: CampData, mode: Mode) {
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
    const team: Entry = {
      id,
      name,
      results: [],
      roster: [],
      total: 0,
      wins: 0,
      solves: 0,
    };
    teams.set(id, team);
    return team;
  }
  for (const team of data.teams) addTeam(team.id, team.name);
  for (const member of data.members) {
    if (member.team) teams.get(member.team)?.roster.push(member.name);
  }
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
    team.results.sort(
      (a, b) => +new Date(b.round.ends) - +new Date(a.round.ends),
    );
    return { ...team, place, tied };
  });
}

type RankedTeam = ReturnType<typeof standings>[number];

function TeamMark({ team }: { team: Entry }) {
  const hue = guildHue(team.name);
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full font-display text-xs font-semibold text-white"
      style={{ backgroundColor: "oklch(0.51 0.16 " + hue + ")" }}
    >
      {guildMonogram(team.name)}
    </span>
  );
}

function Metric({
  label,
  value,
  primary = false,
}: {
  label: string;
  value: number;
  primary?: boolean;
}) {
  return (
    <span className="flex flex-col gap-1">
      <span
        className={
          "num leading-none " +
          (primary ? "text-[19px] font-semibold" : "text-sm font-medium")
        }
      >
        {value}
      </span>
      <span className="text-[11px] leading-none text-muted">{label}</span>
    </span>
  );
}

function TeamRow({
  team,
  mine,
  active,
  select,
}: {
  team: RankedTeam;
  mine: boolean;
  active: boolean;
  select: () => void;
}) {
  const roster = team.roster.join(" · ");
  return (
    <li>
      <button
        type="button"
        id={"league-team-" + team.id}
        aria-expanded={active}
        aria-controls="league-results"
        onClick={select}
        className={
          "flex w-full items-center gap-2 rounded-(--radius-card) border px-2.5 py-3 text-left transition-colors hover:border-accent focus-visible:outline-offset-[-3px] sm:gap-3 sm:px-3 " +
          (active
            ? "border-accent bg-accent-soft"
            : mine
              ? "border-accent/70 bg-accent-soft/50"
              : "border-line bg-card hover:bg-card-2")
        }
      >
        {team.total > 0 ? (
          <>
            <span className="sr-only">
              {team.tied ? "Tied for rank" : "Rank"}
            </span>
            <Medal rank={team.place} />
          </>
        ) : (
          <span className="num w-7 shrink-0 text-center text-muted">—</span>
        )}
        <TeamMark team={team} />
        <span className="min-w-0 grow">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium" title={team.name}>
              {team.name}
            </span>
            {mine && <span className="text-xs text-accent-dk">You</span>}
            {team.wins > 0 && (
              <span
                className="num hidden items-center gap-1 text-[11px] font-semibold sm:flex"
                style={{ color: "var(--streak-b)" }}
                title={team.wins === 1 ? "1 win" : team.wins + " wins"}
              >
                <Crown size={11} />
                {team.wins}
                <span className="sr-only"> wins</span>
              </span>
            )}
          </span>
          <span
            className="mt-0.5 block truncate text-xs text-muted"
            title={roster}
          >
            {team.total > 0 && team.tied ? "Tied · " : ""}
            {roster || "No current roster"}
          </span>
        </span>
        <span className="hidden shrink-0 items-end gap-5 text-right @[34rem]:flex">
          <Metric label="rounds" value={team.results.length} />
          <Metric label="solved" value={team.solves} />
        </span>
        <span className="w-12 shrink-0 text-right sm:w-16">
          <Metric label="points" value={team.total} primary />
        </span>
        <svg
          aria-hidden
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          className={"shrink-0 " + (active ? "text-accent-dk" : "text-muted")}
        >
          <path
            d="m6 3.5 4.5 4.5L6 12.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </li>
  );
}

const colors = {
  sprint: "var(--chart-1)",
  marathon: "var(--accent)",
  icpc: "var(--streak-b)",
};

function Points({ team }: { team: Entry }) {
  const totals = { sprint: 0, marathon: 0, icpc: 0 };
  for (const { round, score } of team.results)
    if (round.mode !== "solo") totals[round.mode] += score.points;
  const formats = (Object.keys(totals) as (keyof typeof totals)[]).filter(
    (m) => totals[m] > 0,
  );
  if (formats.length < 2) return null;
  return (
    <div className="mt-5">
      <h4 className="mb-2 font-medium">Points by format</h4>
      <div
        aria-hidden
        className="flex h-2 gap-0.5 overflow-hidden rounded-full"
      >
        {formats.map((m) => (
          <span
            key={m}
            style={{ flex: totals[m], backgroundColor: colors[m] }}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {formats.map((m) => (
          <span key={m} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: colors[m] }}
            />
            {modes[m]} <strong className="num text-ink">{totals[m]}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

function Results({ team }: { team: RankedTeam }) {
  const [showAll, setShowAll] = useState(false);
  const results = showAll ? team.results : team.results.slice(0, 5);
  return (
    <>
      <div className="mt-5 flex items-end justify-between gap-2 border-y border-line py-4 tabular-nums">
        <Metric value={team.total} label="Points" primary />
        <Metric value={team.results.length} label="Rounds" />
        <Metric value={team.wins} label="Wins" />
        <Metric value={team.solves} label="Solved" />
      </div>
      <Points team={team} />
      {!results.length ? (
        <p className="mt-5 text-muted">
          No finished rounds for this team in this view.
        </p>
      ) : (
        <>
          <h4 className="mt-6 font-medium">
            {showAll ? "All finishes" : "Recent finishes"}
          </h4>
          <ul className="mt-1 divide-y divide-line">
            {results.map(({ round, score }) => {
              const sprint = round.mode === "sprint";
              const result = sprint
                ? score.firsts + (score.firsts === 1 ? " claim" : " claims")
                : score.solves + " / " + round.count + " solved";
              return (
                <li key={score.id}>
                  <Link
                    href={"/guild/rounds/" + round.id + "?view=standings"}
                    className="group flex items-center gap-3 py-3"
                  >
                    <span className="num text-sm font-semibold text-muted">
                      #{score.place}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium group-hover:text-accent-dk">
                        {round.title}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted">
                        {round.mode === "solo" ? "" : modes[round.mode]} ·{" "}
                        {result}
                      </span>
                    </span>
                    <span className="num shrink-0 text-sm font-semibold text-accent-dk">
                      +{score.points} pts
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {team.results.length > 5 && (
            <button
              type="button"
              className="mt-2 text-xs font-medium text-accent-dk hover:underline"
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? "Show recent finishes"
                : "Show all " + team.results.length + " rounds"}
            </button>
          )}
        </>
      )}
    </>
  );
}

export function League({
  data,
  teamId,
}: {
  data: CampData;
  teamId: number | null;
}) {
  const { live } = useGuildLive();
  const [mode, setMode] = useState<Mode>("all");
  const [selected, setSelected] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [scoring, setScoring] = useState(false);
  const rows = useMemo(() => standings(data, mode), [data, mode]);
  const current = rows.find((t) => t.id === selected);
  const anyResults = rows.some((t) => t.results.length);
  const open = !!current && expanded && anyResults;
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const close = useCallback(() => {
    setExpanded(false);
    requestAnimationFrame(() =>
      document.getElementById("league-team-" + selected)?.focus(),
    );
  }, [selected]);
  useEffect(() => {
    if (!open) return;
    panel.current?.scrollTo(0, 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]"))
        close();
    };
    document.addEventListener("keydown", onKey);
    if (window.matchMedia("(max-width: 799px)").matches) {
      closeButton.current?.focus({ preventScroll: true });
      closeButton.current?.scrollIntoView({ block: "nearest" });
    }
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);
  return (
    <section aria-label="Team league">
      <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 sm:gap-x-4">
        <div
          className="flex gap-1 rounded-(--radius-chip) bg-card-2 p-1"
          role="group"
          aria-label="Round format"
        >
          {(Object.keys(modes) as Mode[]).map((m) => (
            <button
              type="button"
              className="rounded-lg px-1.5 py-1.5 text-xs text-muted transition-colors hover:text-ink aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-ink aria-pressed:shadow-sm sm:px-3 sm:text-sm"
              key={m}
              aria-pressed={m === mode}
              onClick={() => {
                setMode(m);
                if (m !== mode) setExpanded(false);
              }}
            >
              {modes[m]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="py-1 text-xs font-medium text-accent-dk hover:underline"
          aria-expanded={scoring}
          aria-controls="league-scoring"
          onClick={() => setScoring(!scoring)}
        >
          <span className="hidden sm:inline">
            {scoring ? "Hide scoring" : "How points work"}
          </span>
          <span className="sm:hidden">Scoring</span>
        </button>
        <span className="ml-auto hidden min-[370px]:flex items-center gap-2 text-xs text-muted">
          <span
            className={
              "size-2 rounded-full " +
              (live ? "live-dot bg-accent" : "bg-muted")
            }
          />
          {live ? "Live" : "Offline"}
        </span>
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
        <div className={styles.split} data-open={open}>
          <ol
            aria-label="League standings"
            className={styles.rows + " @container space-y-1.5"}
          >
            {rows.map((team) => (
              <TeamRow
                key={team.id}
                team={team}
                mine={team.id === teamId}
                active={open && current === team}
                select={() => {
                  if (open && current === team) close();
                  else {
                    setSelected(team.id);
                    setExpanded(true);
                  }
                }}
              />
            ))}
          </ol>
          <aside
            ref={panel}
            id="league-results"
            aria-label="Team details"
            inert={!open}
            className={styles.panel}
          >
            {current && (
              <div className="rounded-(--radius-card) border border-line bg-card p-4 sm:p-5">
                <div className="flex items-center gap-3">
                  <TeamMark team={current} />
                  <div className="min-w-0 grow" aria-live="polite">
                    <h3 className="font-display text-lg font-semibold [overflow-wrap:anywhere]">
                      {current.name}
                    </h3>
                    <p className="text-xs text-muted">
                      {current.total
                        ? (current.tied ? "Tied for #" : "Rank #") +
                          current.place +
                          " · " +
                          (mode === "all" ? "All formats" : modes[mode])
                        : "Unranked"}
                    </p>
                  </div>
                  <button
                    ref={closeButton}
                    type="button"
                    aria-label="Close team details"
                    onClick={close}
                    className="grid size-8 shrink-0 place-items-center rounded-full border border-line text-muted hover:bg-card-2 hover:text-ink"
                  >
                    <svg
                      aria-hidden
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    >
                      <path d="m4 4 8 8M12 4l-8 8" />
                    </svg>
                  </button>
                </div>
                <Results key={current.id + "-" + mode} team={current} />
              </div>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
