import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { CampData, Problem, Round, Score, Run } from "@/lib/bootcamp";
import { CF_CONTESTS } from "@/lib/cf-contests";
import { topic, field } from "./Controls";
import { topicStandings } from "./topic-standings";
import { elapsed } from "./SolveGraph";
import Submissions from "../Submissions";
import { TeamRow } from "./TeamRow";
import { VerdictCode } from "../ui";

type Props = { data: CampData; round: Round; scores: Score[] };
export function indexResults(runs: Run[]) {
  const result = new Map<number, { winner?: Run; attempts: Run[]; solvers: Set<number> }>();
  for (const run of runs) {
    let row = result.get(run.problem);
    if (!row) {
      row = { attempts: [], solvers: new Set() };
      result.set(run.problem, row);
    }
    row.attempts.push(run);
    if (run.verdict === "OK" && !run.upsolve) {
      row.winner ??= run;
      row.solvers.add(run.entry);
    }
  }
  return result;
}

/** A live 5-hour round, where nothing may hint at a problem's difficulty or topic. */
export const blind = (round: Round, now: number) =>
  (round.mode === "icpc" || round.mode === "solo") && now < +new Date(round.ends);

const cfProblem = (url: string) => /\/contest\/(\d+)\/problem\/(\w+)$/.exec(url);

/** Codeforces' submit page with the problem chosen. Like the full contest page, it has no tags. */
export function submitLink(p: Problem) {
  const [, contest, index] = cfProblem(p.url) ?? [];
  return contest && `https://codeforces.com/contest/${contest}/submit/${index}`;
}

export function problemLink(p: Problem, round: Round, playing: boolean, hide = false) {
  if (round.judge === "cf") {
    const [, contest, index] = cfProblem(p.url) ?? [];
    if (!hide || !contest || CF_CONTESTS.some((c) => c.pdf && c.contest === +contest))
      return p.url;
    // A problem's own page lists its tags and rating. The page with every statement
    // doesn't, and the text fragment scrolls to this one. "-" has a meaning in fragments.
    const heading = encodeURIComponent(`${index}. ${p.title}`).replaceAll("-", "%2D");
    return `https://codeforces.com/contest/${contest}/problems#:~:text=${heading}`;
  }
  return (
    "/icpc/kattis?problem=" +
    encodeURIComponent(p.url) +
    (playing ? "&round=" + round.id : "")
  );
}

function Verdict({ code }: { code: string }) {
  if (code === "TESTING") return <span className="text-accent-dk">Judging</span>;
  return <VerdictCode verdict={code} />;
}

const OVERALL = "overall";

function TopicCard({
  t,
  scores,
  data,
  active,
  select,
}: Pick<Props, "data" | "scores"> & {
  t: string;
  active: boolean;
  select: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { rows, total } = useMemo(
    // Marathon scores already count distinct in-round solves across all topics.
    () =>
      t === OVERALL
        ? { rows: scores, total: data.problems.length }
        : topicStandings(t, data.problems, data.runs, scores),
    [t, data.problems, data.runs, scores],
  );
  const mine = rows.find((r) => r.mine);
  const tied = mine && rows.some((r) => !r.mine && r.place === mine.place);
  const title = topic(t) + " standings";
  const leaders = rows.slice(0, 3);
  const pinned = mine && !leaders.some((row) => row.mine) ? mine : undefined;
  const shown = pinned ? [...leaders, pinned] : leaders;
  return (
    <div
      className={
        "contents min-[860px]:relative min-[860px]:flex min-[860px]:min-w-0 min-[860px]:flex-col min-[860px]:rounded-xl min-[860px]:border " +
        (active
          ? "min-[860px]:border-accent min-[860px]:bg-accent-soft"
          : "min-[860px]:border-line min-[860px]:hover:bg-card")
      }
    >
      {/* On wide screens this covers the whole card, under the standings link. */}
      <button
        aria-pressed={active}
        aria-label={
          topic(t) +
          " " +
          (mine ? mine.solves + " / " + total : total + " problems")
        }
        onClick={select}
        className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-line px-1.5 py-2.5 text-left min-[400px]:px-2.5 aria-pressed:border-accent aria-pressed:bg-accent-soft min-[860px]:rounded-b-none min-[860px]:border-0 min-[860px]:p-4 min-[860px]:pb-2 min-[860px]:after:absolute min-[860px]:after:inset-0"
      >
        <span className="flex w-full grow flex-col justify-between gap-1 text-xs font-medium min-[1140px]:flex-row min-[1140px]:flex-wrap min-[1140px]:items-baseline sm:text-sm">
          <span className="[overflow-wrap:anywhere]">
            {t === "dp" ? (
              <>
                <span className="max-[476px]:sr-only">{topic(t)}</span>
                <span aria-hidden className="min-[476px]:hidden">
                  DP
                </span>
              </>
            ) : (
              topic(t)
            )}
          </span>
          <span className="num text-xs text-muted min-[860px]:text-sm whitespace-nowrap">
            {mine ? (
              <>
                {mine.solves}
                <span className="mx-0.5 sm:mx-1">/</span>
                {total}
              </>
            ) : (
              <>
                {total} <span className="max-sm:sr-only">problems</span>
              </>
            )}
          </span>
        </span>
        {mine && (
          <span className="h-1 w-full rounded-full bg-line">
            <span
              className="block h-full rounded-full bg-accent"
              style={{
                width: (100 * mine.solves) / Math.max(total, 1) + "%",
              }}
            />
          </span>
        )}
      </button>
      <div
        className={
          "order-last col-span-full flex-1 flex-col rounded-xl border border-line bg-card px-2 py-1 min-[860px]:order-none min-[860px]:rounded-none min-[860px]:border-0 min-[860px]:bg-transparent min-[860px]:px-2.5 min-[860px]:pt-0 " +
          (active ? "flex" : "hidden min-[860px]:flex")
        }
      >
        {rows.length > 0 ? (
          <ol aria-label={title} className="grow text-[13px] tabular-nums">
            {shown.map((row) => (
              <li key={row.id}>
                {row === pinned && (
                  <span
                    aria-hidden
                    className="block pl-2 text-xs leading-4 text-muted"
                  >
                    …
                  </span>
                )}
                <div
                  className={
                    "flex items-center gap-2 rounded-md px-2 py-1.5 " +
                    (row.mine
                      ? "bg-accent/15 font-semibold text-accent-dk"
                      : "text-ink")
                  }
                >
                  <span
                    className={"w-6 shrink-0 " + (row.mine ? "" : "text-muted")}
                  >
                    #{row.place}
                  </span>
                  <span className="truncate" title={row.name}>
                    {row.name}
                  </span>
                  {row.mine && <span className="text-xs font-medium">You</span>}
                  <span className="ml-auto pl-1">
                    {row.solves}
                    <span className="sr-only"> solved</span>
                  </span>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="p-2 text-xs text-muted">No submissions yet.</p>
        )}
        {rows.length > 0 && (
          <button
            aria-haspopup="dialog"
            aria-label={
              "View " +
              title +
              (mine
                ? ", " +
                  (tied ? "tied " : "") +
                  "#" +
                  mine.place +
                  " of " +
                  rows.length
                : "")
            }
            onClick={() => dialog.current?.showModal()}
            className="relative flex items-center gap-1 self-start rounded-md px-2 py-2 text-xs font-medium text-accent-dk hover:underline"
          >
            <span>Full standings</span>
            <svg
              aria-hidden
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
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
        )}
      </div>
      <dialog
        ref={dialog}
        aria-label={title}
        className="m-auto w-md max-w-[94vw] max-h-[80dvh] rounded-2xl border border-line bg-card p-4 text-ink backdrop:bg-black/50 sm:p-6"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold">{title}</h2>
          <button
            className="py-2 text-sm font-medium text-muted hover:text-ink"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </div>
        {rows.length ? (
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-xs text-muted">
              <tr>
                <th className="px-2 pb-2 font-medium">Rank</th>
                <th className="w-full px-2 pb-2 font-medium">Team</th>
                <th className="px-2 pb-2 text-right font-medium">Solved</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className={
                    "border-t border-line " +
                    (r.mine ? "bg-accent-soft font-medium" : "")
                  }
                >
                  <td className="px-2 py-3">#{r.place}</td>
                  <th
                    scope="row"
                    className="px-2 py-3 font-medium [overflow-wrap:anywhere]"
                  >
                    {r.name}
                    {r.mine && (
                      <span className="text-xs text-accent-dk"> · You</span>
                    )}
                  </th>
                  <td className="whitespace-nowrap px-2 py-3 text-right">
                    {r.solves} <span className="text-muted">/ {total}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-muted">No submissions yet.</p>
        )}
      </dialog>
    </div>
  );
}

/** Everyone's submissions in the round, newest first. */
export function submissionFeed(data: CampData, scores: Score[]) {
  const titles = new Map(data.problems.map((p) => [p.id, p.title]));
  const teams = new Map(scores.map((s) => [s.id, s.team_id === null ? null : s.name]));
  return data.runs
    .map((r, id) => ({
      id,
      user_id: r.player,
      name: r.member,
      verdict: r.verdict,
      submitted_at: r.sent,
      label: [teams.get(r.entry), titles.get(r.problem)].filter(Boolean).join(" · "),
    }))
    .reverse()
    .slice(0, 30);
}

export function Board({
  data,
  round,
  scores,
  playing,
  me,
}: Props & { playing: boolean; me: number }) {
  const marathon = round.mode === "marathon";
  const sprint = round.mode === "sprint";
  const params = useSearchParams();
  const requested = params.get("topic");
  const lanes = marathon ? [...round.topics, OVERALL] : [];
  const lane = requested && lanes.includes(requested) ? requested : lanes[0];
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<number>();
  const mine = scores.find((s) => s.mine);
  const results = indexResults(data.runs);
  // Everyone who submitted during the round. Practice afterwards doesn't count.
  const entrants = new Set(data.runs.filter((r) => !r.upsolve).map((r) => r.entry)).size;
  const side = round.mode === "solo" ? "Players" : "Teams";
  const allowEntry = playing && data.now < +new Date(round.ends) + 604800000;
  const hide = round.judge === "cf" && blind(round, data.now);
  const submits = hide && playing;
  const rows = data.problems.map((p) => {
    const info = results.get(p.id);
    const attempts = info?.attempts.filter((a) => a.entry === mine?.id) ?? [];
    const accepted = attempts.find((a) => a.verdict === "OK");
    const claimed = scores.find((s) => s.id === info?.winner?.entry);
    return { p, attempts, accepted, claimed, solvers: info?.solvers.size ?? 0 };
  });
  const filters = [
    "All",
    ...(playing ? ["Unsolved", "Retry"] : []),
    ...(sprint ? ["Unclaimed"] : []),
  ];
  const visible = rows.filter(
    ({ p, attempts, accepted, claimed }) =>
      (!lane || lane === OVERALL || p.topic === lane) &&
      p.title.toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === "All" ||
        (filter === "Unclaimed"
          ? !claimed
          : !accepted && (filter !== "Retry" || attempts.length))),
  );
  const grid =
    "grid items-center " +
    (submits ? "grid-cols-[2rem_minmax(0,1fr)_auto_auto]" : "grid-cols-[2rem_minmax(0,1fr)_auto]") +
    " md:grid-cols-[2.75rem_minmax(0,1fr)_3.5rem_6.5rem_minmax(6rem,18%)_3rem_6rem] gap-1 sm:gap-3 px-1 sm:px-3";
  return (
    <section aria-label="Round problems">
      {marathon && (
        <div className="mb-5 grid grid-cols-4 gap-1.5 sm:gap-3">
          {lanes.map((t) => (
            <TopicCard
              key={t}
              t={t}
              scores={scores}
              data={data}
              active={lane === t}
              select={() => {
                const url = new URL(window.location.href);
                url.searchParams.set("topic", t);
                window.history.replaceState(null, "", url);
                setQuery("");
                setOpened(undefined);
              }}
            />
          ))}
        </div>
      )}
      {playing && data.now < +new Date(round.ends) && (
        <div className="mb-5">
          <Submissions
            items={submissionFeed(data, scores)}
            meId={me}
            first={3}
            judge={round.judge === "cf" ? "Codeforces" : "Kattis"}
          />
        </div>
      )}
      {hide && (
        <p className="mb-4 text-sm text-muted">
          Ratings are hidden until the round ends. Codeforces problem pages also show tags, so
          open problems from here, or turn off “Show tags for unsolved problems” in your{" "}
          <a
            href="https://codeforces.com/settings/general"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-dk underline underline-offset-2"
          >
            Codeforces settings
          </a>
          .
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {filters.length > 1 && (
          <div className="flex flex-wrap gap-1 rounded-lg border border-line bg-card p-1">
            {filters.map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className="rounded-md px-2.5 py-1.5 text-xs font-medium text-muted hover:text-ink aria-pressed:bg-card-2 aria-pressed:text-ink sm:px-4 sm:text-sm"
              >
                {f}
              </button>
            ))}
          </div>
        )}
        <input
          type="search"
          className={field + " sm:max-w-60"}
          aria-label="Find problem"
          placeholder="Find problem"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className={grid + " pb-2 text-xs font-medium text-muted"}>
        <span>#</span>
        <span>Problem</span>
        <span className="hidden md:block">
          {round.judge === "cf" && !hide ? "Rating" : ""}
        </span>
        <span className="hidden md:block">{side} solved</span>
        <span className="hidden md:block">
          {sprint ? "Claimed by" : playing ? "Solved by" : ""}
        </span>
        <span className="hidden md:block">{playing ? "Tries" : ""}</span>
        <span className="text-right">
          {playing ? "Your result" : sprint ? "Claim" : ""}
        </span>
      </div>
      <ol className="divide-y divide-line border-y border-line">
        {visible.map(({ p, attempts, accepted, claimed, solvers }) => {
          const latest = attempts.at(-1);
          const by = sprint ? claimed?.name : accepted?.member;
          const expanded = opened === p.id;
          return (
            <li key={p.id}>
              <div className={grid + " hover:bg-card"}>
                <span className="num text-xs text-muted">
                  {String(p.pos).padStart(2, "0")}
                </span>
                <a
                  href={problemLink(p, round, allowEntry, hide)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 py-3.5 font-medium hover:text-accent-dk [overflow-wrap:anywhere]"
                >
                  {p.title}
                  <span className="ml-1 text-xs text-muted" aria-hidden>
                    ↗
                  </span>
                  {lane === OVERALL && (
                    <span className="hidden text-xs font-normal text-muted md:block">
                      {topic(p.topic)}
                    </span>
                  )}
                  <span className="block text-xs font-normal text-muted md:hidden">
                    {[
                      lane === OVERALL && topic(p.topic),
                      p.rating,
                      entrants > 0 && `${solvers}/${entrants} solved`,
                      by,
                      attempts.length > 0 &&
                        attempts.length + (attempts.length === 1 ? " try" : " tries"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </a>
                {submits ? (
                  <a
                    href={submitLink(p)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={"Submit " + p.title + " on Codeforces"}
                    className="px-1 py-3.5 text-xs font-medium text-accent-dk hover:underline sm:text-sm md:px-0"
                  >
                    Submit
                  </a>
                ) : (
                  <span className="hidden tabular-nums text-muted md:block">
                    {p.rating}
                  </span>
                )}
                <span className="hidden tabular-nums text-muted md:block">
                  {entrants > 0 ? `${solvers} / ${entrants}` : "—"}
                </span>
                <span className="hidden truncate text-muted md:block" title={by}>
                  {by ?? (sprint ? "Unclaimed" : "")}
                </span>
                <span className="hidden tabular-nums text-muted md:block">
                  {attempts.length || ""}
                </span>
                {latest ? (
                  <button
                    aria-expanded={expanded}
                    aria-label={"Attempts for " + p.title}
                    onClick={() => setOpened(expanded ? undefined : p.id)}
                    className="py-3 text-right text-xs font-medium sm:text-sm"
                  >
                    {accepted?.upsolve ? (
                      <span className="text-ac">Upsolved</span>
                    ) : (
                      <Verdict code={(accepted ?? latest).verdict} />
                    )}
                    <span className="ml-1.5 text-muted">
                      {expanded ? "−" : "+"}
                    </span>
                  </button>
                ) : (
                  <span className="text-right text-xs text-muted">
                    {playing
                      ? "Unsolved"
                      : sprint
                        ? claimed
                          ? "Claimed"
                          : "Open"
                        : ""}
                  </span>
                )}
              </div>
              {expanded && (
                <ul className="mb-3 rounded-lg bg-card px-3 py-1 text-xs">
                  {attempts.map((a, i) => (
                    <li
                      key={i}
                      className="flex flex-wrap items-center gap-3 py-2"
                    >
                      <span className="num text-muted">
                        {elapsed(a.minutes)}
                      </span>
                      <span className="flex-1">{a.member}</span>
                      {a.upsolve && <span>Practice</span>}
                      <Verdict code={a.verdict} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      {!visible.length && (
        <p className="py-8 text-center text-muted">No matching problems.</p>
      )}
    </section>
  );
}

export function Standings({
  data,
  round,
  scores,
  me,
  inspect,
}: Props & { me: number; inspect: (id?: number) => void }) {
  const solo = round.mode === "solo";
  const sprint = round.mode === "sprint";
  const penalty = round.mode === "icpc" || solo;
  const base = scores.find((s) => s.mine) ?? scores[0];
  const value = (s: Score) => (sprint ? s.firsts : s.solves);
  // Any team can still join a live marathon or 5-hour round, so the ones that
  // haven't submitted are listed too. A sprint's teams are set at registration.
  const waiting =
    solo || sprint || data.now >= +new Date(round.ends)
      ? []
      : data.teams.filter((t) => !scores.some((s) => s.team_id === t.id));
  const label = sprint ? "claims" : "solved";
  if (!scores.length && !waiting.length)
    return (
      <p className="py-6 text-muted">
        {sprint
          ? "No registrations."
          : `No submissions yet. ${solo ? "Players" : "Teams"} appear here after their first one.`}
      </p>
    );
  return (
    <ol aria-label="Round standings" className="@container space-y-1.5">
      {scores.map((s) => {
        const roster = solo
          ? ""
          : data.players
              .filter((p) => p.entry === s.id)
              .map((p) => p.name)
              .join(" · ");
        const scored = value(s) > 0;
        return (
          <TeamRow
            key={s.id}
            name={s.name}
            place={scored ? s.place : undefined}
            tied={scored && scores.some((o) => o !== s && o.place === s.place)}
            mine={s.mine}
            detail={
              penalty ? (
                <>
                  <span className="@[34rem]:hidden">
                    {s.penalty} penalty{roster && " · "}
                  </span>
                  {roster}
                </>
              ) : (
                roster
              )
            }
            detailTitle={roster}
            metrics={penalty ? [{ label: "penalty", value: s.penalty }] : []}
            score={{ label, value: value(s) }}
            title={s === base ? "Insights" : "Compare"}
            onClick={() => inspect(s === base ? undefined : s.id)}
          />
        );
      })}
      {waiting.map((t) => {
        const members = data.members.filter((m) => m.team === t.id);
        return (
          <TeamRow
            key={"team-" + t.id}
            name={t.name}
            // Someone who changed teams mid-round still counts for the first one.
            mine={!scores.some((s) => s.mine) && members.some((m) => m.id === me)}
            detail={members.map((m) => m.name).join(" · ") || "No current roster"}
            metrics={penalty ? [{ label: "penalty", value: 0 }] : []}
            score={{ label, value: 0 }}
          />
        );
      })}
    </ol>
  );
}
