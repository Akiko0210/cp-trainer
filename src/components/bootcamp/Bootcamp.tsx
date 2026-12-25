"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useGuildLive } from "../GuildLive";
import type { CampData, Round, Score } from "@/lib/bootcamp";
import {
  Schedule,
  Teams,
  action,
  box,
  formats,
  quiet,
  type Command,
} from "./Controls";
import { Training, Manage } from "./Training";
import LocalTime from "../LocalTime";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Board, Standings } from "./Board";
import { Insights } from "./SolveGraph";

function phase(r: Round, now: number) {
  return +new Date(r.starts) > now
    ? "Upcoming"
    : +new Date(r.ends) > now
      ? "Live"
      : "Finished";
}
function clock(time: number) {
  const seconds = Math.max(0, Math.ceil(time / 1000));
  const unit = (n: number) => String(n).padStart(2, "0");
  return (
    (seconds >= 86400 ? Math.floor(seconds / 86400) + "d " : "") +
    [
      Math.floor(seconds / 3600) % 24,
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ]
      .map(unit)
      .join(":")
  );
}
function Countdown({ target, now }: { target: number; now: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="num text-lg">{clock(target - now - elapsed)}</span>;
}
function League({
  data,
  open,
}: {
  data: CampData;
  open: (id: number) => void;
}) {
  const [mode, setMode] = useState("all");
  const rounds = new Map(
    data.rounds
      .filter(
        (r) =>
          r.mode !== "solo" &&
          (mode === "all" || mode === r.mode) &&
          phase(r, data.now) === "Finished",
      )
      .map((r) => [r.id, r]),
  );
  const teams = new Map<
    number,
    { name: string; results: Score[]; total: number }
  >();
  for (const team of data.teams)
    teams.set(team.id, { name: team.name, results: [], total: 0 });
  for (const score of data.scores) {
    if (!score.team_id || !rounds.has(score.round_id)) continue;
    const row = teams.get(score.team_id) ?? {
      name: score.name,
      results: [],
      total: 0,
    };
    row.results.push(score);
    row.total += score.points;
    teams.set(score.team_id, row);
  }
  const board = [...teams.entries()].sort((a, b) => b[1].total - a[1].total);
  return (
    <section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-xl font-semibold">Team league</h2>
        <div className="flex flex-wrap gap-1">
          {(["all", "sprint", "marathon", "icpc"] as const).map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              className="rounded-lg px-3 py-2 font-medium text-muted hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-accent-dk"
              onClick={() => setMode(m)}
            >
              {m === "all" ? "All" : formats[m][0]}
            </button>
          ))}
        </div>
      </div>
      <details className="my-3 text-muted">
        <summary className="cursor-pointer text-xs">League scoring</summary>
        <p className="mt-2">
          First place earns 10 points, second 7, third 5 and other scoring teams
          2. Tied teams earn the same points.
        </p>
      </details>
      {board.map(([id, t]) => (
        <details key={id} className="border-t border-line py-3">
          <summary className="cursor-pointer">
            <span className="num mr-3 text-muted">
              #{1 + board.findIndex(([, v]) => v.total === t.total)}
            </span>
            <strong className="break-words">{t.name}</strong>
            <span className="num float-right">{t.total} pts</span>
            <div className="ml-5 mt-1 text-xs text-muted">
              {t.results.length} rounds ·{" "}
              {t.results.filter((s) => s.points === 10).length} wins ·{" "}
              {t.results.reduce((n, s) => n + s.solves, 0)} solves
            </div>
            <div className="ml-5 mt-2 h-1.5 rounded-full bg-line">
              <div
                className="h-full rounded-full bg-accent"
                style={{
                  width: (100 * t.total) / Math.max(1, board[0][1].total) + "%",
                }}
              />
            </div>
          </summary>
          {t.results.map((s) => (
            <button
              key={s.id}
              className="mt-2 flex w-full justify-between gap-2 text-left text-accent-dk"
              onClick={() => open(s.round_id)}
            >
              {rounds.get(s.round_id)?.title} · #{s.place} ↗
              <span>+{s.points}</span>
            </button>
          ))}
          {!t.results.length && (
            <p className="mt-2 text-muted">No completed rounds yet.</p>
          )}
        </details>
      ))}
      {!board.length && "Create teams to start the league."}
    </section>
  );
}

const pathFor = (id: number) => "/guild/rounds/" + id;
function Rounds({ data }: { data: CampData }) {
  if (!data.rounds.length)
    return <p className="py-10 text-center text-muted">No rounds scheduled.</p>;
  const results = new Map(
    data.scores.filter((s) => s.mine).map((s) => [s.round_id, s]),
  );
  return (
    <div className="space-y-8">
      {["Live", "Upcoming", "Finished"].map((group) => {
        const list = data.rounds.filter((r) => phase(r, data.now) === group);
        return (
          list.length > 0 && (
            <section key={group}>
              <h2 className="mb-2 text-sm font-medium text-muted">{group}</h2>
              <ul className="divide-y divide-line rounded-xl border border-line bg-card">
                {list.map((r) => {
                  const mine = results.get(r.id);
                  const upcoming = group === "Upcoming";
                  const url = pathFor(r.id);
                  const tasks = data.assignments.filter(
                    (a) => a.round_id === r.id && +new Date(a.due) > data.now,
                  ).length;
                  return (
                    <li
                      key={r.id}
                      className="flex flex-wrap items-center justify-between gap-x-4 px-4 sm:px-5"
                    >
                      <Link
                        className="group flex min-w-0 grow flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4"
                        href={url}
                      >
                        <div className="min-w-0">
                          <h3 className="text-base font-semibold group-hover:text-accent-dk [overflow-wrap:anywhere]">
                            {r.title}{" "}
                            <span className="ml-1 text-muted" aria-hidden>
                              →
                            </span>
                          </h3>
                          <p className="mt-1 text-xs text-muted">
                            {formats[r.mode][0]} · {formats[r.mode][1]} ·{" "}
                            <LocalTime
                              iso={new Date(r.starts).toISOString()}
                              mode="dateTime"
                            />
                          </p>
                        </div>
                        {mine && (
                          <span className="text-sm tabular-nums">
                            {upcoming
                              ? "Registered"
                              : r.mode === "sprint"
                                ? mine.firsts + " claims"
                                : mine.solves + " / " + r.count + " solved"}
                          </span>
                        )}
                      </Link>
                      {!upcoming && (
                        <div className="flex items-center gap-4 pb-3 text-sm font-medium text-accent-dk sm:py-3">
                          {!!tasks && (
                            <Link
                              className="hover:underline"
                              href={url + "?view=assignments"}
                            >
                              {tasks} due
                            </Link>
                          )}
                          <Link
                            className="py-2 hover:underline"
                            aria-label={"Insights for " + r.title}
                            href={url + "?view=insights"}
                          >
                            Insights
                          </Link>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )
        );
      })}
    </div>
  );
}

export default function Bootcamp({
  guild,
  user,
  initial,
  roundId,
}: {
  guild: number;
  user: number;
  initial: CampData;
  roundId?: number;
}) {
  const [data, setData] = useState(initial);
  const router = useRouter();
  const params = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [focus, setFocus] = useState<number>();
  const endpoint = "/api/guild/bootcamp?guild=" + guild;
  const { version } = useGuildLive();
  const previous = useRef(version);

  const request = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++request.current;

    try {
      const response = await fetch(
        endpoint + (roundId ? "&round=" + roundId : ""),
      );
      if (response.status === 401)
        throw new Error(
          "Your session expired. Sign in again to refresh this round.",
        );
      if (response.status === 404)
        throw new Error(
          "This Bootcamp is unavailable for the current account.",
        );
      if (!response.ok)
        throw new Error("Couldn’t refresh this round. Try Refresh again.");
      const next: CampData = await response.json();
      if (request.current === sequence) {
        setData(next);
        setRefreshError("");
      }
    } catch (error) {
      if (request.current === sequence)
        setRefreshError(
          error instanceof Error && error.message.startsWith("Failed to fetch")
            ? "Couldn’t reach the server to refresh this round."
            : error instanceof Error
              ? error.message
              : "Couldn’t refresh this round.",
        );
    }
  }, [endpoint, roundId]);
  useEffect(() => {
    if (previous.current === version) return;
    previous.current = version;
    void refresh();
  }, [version, refresh]);
  useEffect(() => {
    const boundary = Math.min(
      ...data.rounds
        .flatMap((r) => [
          +new Date(r.starts),
          +new Date(r.ends),
          +new Date(r.ends) + 7200000,
        ])
        .filter((t) => t > data.now),
    );
    const wake = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", wake);
    const timer = Number.isFinite(boundary)
      ? setTimeout(wake, Math.min(2147483647, boundary - data.now + 100))
      : undefined;
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [data, refresh]);
  const run: Command = async (action, values = {}) => {
    if (busy) return false;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(
        action === "sync" ? "/api/sync?quick=1" : endpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...values }),
        },
      );
      const result = await res.json();
      if (!res.ok) {
        setNotice(result.error ?? "Please retry.");
        return false;
      }
      if (action === "sync")
        setNotice("Checked your latest Codeforces submissions.");
      if (action === "assign") setNotice("Assignment published.");
      if (action === "schedule") {
        setCreating(false);
        router.push(pathFor(result.selected));
        return true;
      }
      if (action === "cancel") {
        router.replace("/guild");
        return true;
      }
      await refresh();
      return true;
    } catch {
      setNotice("Connection interrupted. Refresh before trying again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  // The graph clock advances across tab switches without polling the server.
  const [tick, setTick] = useState(initial.now);
  const round = data.rounds.find((r) => r.id === roundId);
  const start =
    round && round.mode !== "marathon" ? +new Date(round.starts) : 0;
  const end = round ? +new Date(round.ends) : 0;
  useEffect(() => {
    if (!start || data.now < start || data.now >= end) return;
    const mounted = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    function advance() {
      const now = data.now + (Date.now() - mounted);
      setTick(now);
      if (now < end)
        timer = setTimeout(advance, 60000 - ((now - start) % 60000));
    }
    timer = setTimeout(advance, 60000 - ((data.now - start) % 60000));
    return () => clearTimeout(timer);
  }, [data.now, start, end]);
  const me = data.members.find((m) => m.id === user);
  if (!me) return <p>Please reopen your guild.</p>;
  const admin = me.role !== "member";
  const team = data.teams.find((t) => t.id === me.team);
  const invites = data.invitations.filter((i) => i.recipient === user).length;

  const scores = data.scores.filter((s) => s.round_id === round?.id);
  const mine = scores.find((s) => s.mine);
  const upcoming = round && phase(round, data.now) === "Upcoming";
  const solo = round?.mode === "solo";

  const tabs = round
    ? ["Problems", "Standings", "Insights", "Assignments"]
    : ["Rounds", "Teams", "League", ...(admin ? ["Manage"] : [])];
  const tab =
    tabs.find((t) => t.toLowerCase() === params.get("view")) ??
    (!round && !data.rounds.length ? "Teams" : tabs[0]);
  function view(name: string) {
    setCreating(false);
    setNotice("");
    if (name !== tab) {
      const url = new URL(window.location.href);
      url.searchParams.set("view", name.toLowerCase());
      window.history.pushState(null, "", url);
    }
  }
  if (roundId && !round)
    return (
      <p>
        Round unavailable.{" "}
        <Link className="text-accent-dk" href="/guild">
          Back to rounds
        </Link>
      </p>
    );
  const finished = round && phase(round, data.now) === "Finished";
  const canSync =
    mine &&
    round?.judge === "cf" &&
    data.worker &&
    !upcoming &&
    data.now < +new Date(round.ends) + 604800000;
  return (
    <section className="space-y-5 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl [overflow-wrap:anywhere]">
            {round?.title ?? "ICPC Bootcamp"}
          </h1>
          {round ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-muted">
              {finished ? (
                <span>
                  {data.now < +new Date(round.ends) + 7200000
                    ? "Provisional"
                    : "Finished"}{" "}
                  ·{" "}
                  <LocalTime
                    iso={new Date(round.ends).toISOString()}
                    mode="dateTime"
                  />
                </span>
              ) : (
                <span>
                  {upcoming ? "Starts in" : "Time left"}{" "}
                  <Countdown
                    key={data.now}
                    now={data.now}
                    target={+new Date(upcoming ? round.starts : round.ends)}
                  />
                </span>
              )}
              <span>
                ·{" "}
                {mine?.name ??
                  (upcoming ? formats[round.mode][0] : "Spectating")}
              </span>
              {!finished && !data.worker && <span>· Live sync offline</span>}
            </div>
          ) : (
            team && <p className="mt-1 text-muted">{team.name}</p>
          )}
        </div>
        {!round && admin && !creating && (
          <button className={action} onClick={() => setCreating(true)}>
            + New round
          </button>
        )}
        {round && !upcoming && mine && (
          <div className="flex items-baseline gap-2">
            <strong className="num text-2xl font-medium">
              {round.mode === "sprint" ? mine.firsts : mine.solves}
              <span className="text-base text-muted"> / {round.count}</span>
            </strong>
            <span className="text-muted">
              {round.mode === "sprint" ? "claimed" : "solved"} · #{mine.place}
            </span>
          </div>
        )}
      </header>
      {!upcoming && (
        <nav
          aria-label={round ? "Round" : "Bootcamp"}
          className="flex flex-wrap items-center justify-between gap-x-4 border-b border-line"
        >
          <div className="flex max-w-full gap-2 overflow-x-auto min-[350px]:gap-4 sm:gap-7">
            {tabs.map((t) => (
              <button
                key={t}
                className="shrink-0 border-b-2 border-transparent pb-3 pt-1 text-[13px] font-medium text-muted hover:text-ink aria-pressed:border-accent aria-pressed:text-accent-dk sm:text-sm"
                aria-pressed={!creating && tab === t}
                onClick={() => view(t)}
              >
                {t}
                {t === "Teams" && !!invites ? " (" + invites + ")" : ""}
              </button>
            ))}
          </div>
          {canSync && (
            <button
              disabled={busy}
              className="pb-2 text-xs font-medium text-accent-dk hover:underline"
              onClick={() => run("sync")}
            >
              Sync submissions
            </button>
          )}
        </nav>
      )}
      {refreshError && (
        <p role="alert">
          {refreshError}{" "}
          <button className={quiet} onClick={() => refresh()}>
            Refresh
          </button>
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-accent-soft p-3">
          {notice}
        </p>
      )}
      <fieldset
        disabled={busy}
        className="min-w-0 space-y-4 disabled:opacity-70"
      >
        {creating ? (
          <Schedule
            endpoint={endpoint}
            run={run}
            close={() => setCreating(false)}
          />
        ) : round ? (
          upcoming ? (
            <>
              <div className={box}>
                <h2 className="font-medium">
                  <LocalTime
                    iso={new Date(round.starts).toISOString()}
                    mode="dateTime"
                  />{" "}
                  · {formats[round.mode][1]} ·{" "}
                  {round.judge === "cf" ? "Codeforces" : "Kattis"}
                </h2>
                <p className="mt-1 text-muted">{formats[round.mode][2]}</p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {solo || me.captain ? (
                    <button
                      className={action}
                      onClick={() =>
                        run(mine ? "unregister" : "register", {
                          id: round.id,
                        })
                      }
                    >
                      {mine
                        ? "Withdraw entry"
                        : solo
                          ? "Register"
                          : "Register team"}
                    </button>
                  ) : (
                    <p>
                      {team
                        ? "Your captain registers the team."
                        : "Join a team of three to register."}
                    </p>
                  )}
                  {admin && (
                    <button
                      className={quiet}
                      onClick={() => {
                        if (
                          confirm("Cancel this round and any weekly repeats?")
                        )
                          void run("cancel", { id: round.id });
                      }}
                    >
                      Cancel round
                    </button>
                  )}
                </div>
              </div>
              <h2 className="font-medium">
                Registered {solo ? "players" : "teams"} ({scores.length})
              </h2>
              {scores.map((s) => (
                <div key={s.id} className="border-t border-line py-2">
                  <strong>{s.name}</strong>
                  {!solo &&
                    " · " +
                      data.players
                        .filter((p) => p.entry === s.id)
                        .map((p) => p.name)
                        .join(", ")}
                </div>
              ))}
            </>
          ) : tab === "Assignments" ? (
            <Training
              data={data}
              round={round}
              scores={scores}
              admin={admin}
              run={run}
              change={(id) => router.push(pathFor(id) + "?view=assignments")}
            />
          ) : tab === "Insights" ? (
            <Insights
              data={data}
              round={round}
              scores={scores}
              clock={Math.max(tick, data.now)}
              compareId={focus}
              compare={setFocus}
            />
          ) : tab === "Standings" ? (
            <Standings
              round={round}
              scores={scores}
              inspect={(id) => {
                setFocus(id);
                view("Insights");
              }}
            />
          ) : (
            <Board data={data} round={round} scores={scores} />
          )
        ) : tab === "Manage" && admin ? (
          <Manage me={me} data={data} run={run} />
        ) : tab === "Teams" ? (
          <Teams data={data} me={me} run={run} />
        ) : tab === "League" ? (
          <League data={data} open={(id) => router.push(pathFor(id))} />
        ) : (
          <Rounds data={data} />
        )}
      </fieldset>
      {!round && !creating && (
        <nav
          aria-label="Guild activities"
          className="flex flex-wrap gap-x-6 gap-y-2 border-t border-line py-4 text-muted"
        >
          {[
            ["standings", "Members"],
            ["champions", "Champions"],
            ["duels", "Duels"],
            ["contests", "Contests"],
            ["battles", "Battle arena"],
          ].map(([href, name]) => (
            <Link
              key={href}
              className="py-1 hover:text-ink"
              href={"/guild/" + href}
            >
              {name}
            </Link>
          ))}
        </nav>
      )}
    </section>
  );
}
