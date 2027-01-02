"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useGuildLive } from "../GuildLive";
import type { CampData, Round } from "@/lib/bootcamp";
import {
  Reschedule,
  Schedule,
  Teams,
  action,
  box,
  difficulty,
  formats,
  lasts,
  quiet,
  type Command,
} from "./Controls";
import { League } from "./League";
import { Manage } from "./Manage";
import { endedJudging, isJudging } from "../arena-ui";
import LocalTime from "../LocalTime";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Board, Standings } from "./Board";
import { inOrder } from "./topic-standings";
import { Medal } from "../guild-ui";
import { PlatformMark } from "../contest-ui";
import { ConnectKattis, KattisWarning, WarningIcon } from "../kattis/ConnectKattis";
import { Insights } from "./SolveGraph";
import { entryFor, type Entry } from "./entry";
import TeamDuels from "./TeamDuels";

export function phase(r: Round, now: number) {
  return +new Date(r.starts) > now
    ? "Upcoming"
    : +new Date(r.ends) > now
      ? "Live"
      : "Finished";
}
export function clock(time: number) {
  const seconds = Math.max(0, Math.ceil(time / 1000));
  const unit = (n: number) => String(n % 60).padStart(2, "0");
  return (
    (seconds >= 86400 ? Math.floor(seconds / 86400) + "d " : "") +
    [
      Math.floor(seconds / 3600) % 24,
      unit(Math.floor(seconds / 60)),
      unit(seconds),
    ].join(":")
  );
}
/*
  When each server time reached this browser. A countdown can mount long after
  its data arrived (switching tabs here, or going back to a cached page), and
  counting from the mount would show time that has already passed.
*/
const arrivals = new Map<number, number>();
function arrived(now: number) {
  const at = arrivals.get(now) ?? Date.now();
  arrivals.set(now, at);
  return at;
}
function Countdown({ target, now }: { target: number; now: number }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = arrived(now);
    const tick = () => setElapsed(Date.now() - start);
    const first = setTimeout(tick);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [now]);
  return <span className="num text-lg">{clock(target - now - elapsed)}</span>;
}
function EntryNote({ entry }: { entry?: Entry }) {
  return entry?.note ? (
    <p className="mt-3 rounded-lg bg-accent-soft p-3">
      {entry.note}{" "}
      {entry.link && (
        <Link
          className="font-medium text-accent-dk hover:underline"
          href={entry.link.href}
        >
          {entry.link.label}
        </Link>
      )}
    </p>
  ) : null;
}
const judges = { cf: "Codeforces", kattis: "Kattis" };
/** Only where no verdict shows: Codeforces' logo has a red bar, and red means WA. */
function Judge({ judge }: { judge: Round["judge"] }) {
  return (
    <span className="inline-flex items-center gap-1 align-bottom font-medium text-ink">
      <span aria-hidden>
        <PlatformMark platform={judges[judge]} size={14} />
      </span>
      {judges[judge]}
    </span>
  );
}
const pathFor = (id: number) => "/guild/rounds/" + id;
export function Rounds({
  data,
  keyless,
  onConnected = () => {},
}: {
  data: CampData;
  /** The viewer has no working Kattis key, and this server could take one. */
  keyless?: boolean;
  onConnected?: () => void;
}) {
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
                  // As in the standings, there is no rank before the first point.
                  const ranked =
                    !upcoming && mine && (r.mode === "sprint" ? mine.firsts : mine.solves) > 0;
                  const url = pathFor(r.id);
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
                            <Judge judge={r.judge} /> · {formats[r.mode][0]} ·{" "}
                            {lasts(r)} · {difficulty(r) && difficulty(r) + " · "}
                            <LocalTime
                              iso={new Date(r.starts).toISOString()}
                              mode="dateTime"
                            />
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                          {!mine && group === "Live" && r.mode !== "sprint" && (
                            <span className="text-accent-dk">Open to join</span>
                          )}
                          {mine && (
                            <span className="flex items-center gap-3 tabular-nums">
                              {upcoming
                                ? "Registered"
                                : r.mode === "sprint"
                                  ? mine.firsts + " claims"
                                  : mine.solves + " / " + r.count + " solved"}
                              {ranked && (
                                <span
                                  title={"Rank " + mine.place}
                                  // Below third the badge has no fill of its own.
                                  className={mine.place > 3 ? "rounded-lg border border-line" : ""}
                                >
                                  <span className="sr-only">Rank </span>
                                  <Medal rank={mine.place} />
                                </span>
                              )}
                            </span>
                          )}
                          {group !== "Finished" && (
                            <span className="whitespace-nowrap text-muted">
                              {upcoming ? "Starts in" : "Ends in"}{" "}
                              <span className="text-ink">
                                <Countdown
                                  key={data.now}
                                  now={data.now}
                                  target={+new Date(upcoming ? r.starts : r.ends)}
                                />
                              </span>
                            </span>
                          )}
                        </div>
                      </Link>
                      {keyless && r.judge === "kattis" && group !== "Finished" && (
                        <ConnectKattis
                          aria-label={"Connect Kattis to play " + r.title}
                          className="my-3 flex items-center gap-1.5 rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent-dk hover:underline"
                          onConnected={onConnected}
                        >
                          <WarningIcon />
                          Connect Kattis to play
                        </ConnectKattis>
                      )}
                      {!upcoming && (
                        <Link
                          className="py-3 text-sm font-medium text-accent-dk hover:underline"
                          aria-label={"Insights for " + r.title}
                          href={url + "?view=insights"}
                        >
                          Insights
                        </Link>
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
  leave,
}: {
  guild: number;
  user: number;
  initial: CampData;
  roundId?: number;
  /** The link to leave the guild, shown under the League. */
  leave?: React.ReactNode;
}) {
  const [data, setData] = useState(initial);
  const router = useRouter();
  const params = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [moving, setMoving] = useState(false);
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
        endpoint + "&assignments=0" + (roundId ? "&round=" + roundId : ""),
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
  // Going back shows the page as it was, so bring an old copy up to date.
  useEffect(() => {
    if (Date.now() - arrived(initial.now) < 1000) return;
    const timer = setTimeout(refresh);
    return () => clearTimeout(timer);
  }, [initial.now, refresh]);
  useEffect(() => {
    arrived(data.now);
  }, [data.now]);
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

  const scores = inOrder(
    data.scores.filter((s) => s.round_id === round?.id),
    data.runs,
    round?.mode === "sprint",
  );
  const mine = scores.find((s) => s.mine);
  const upcoming = round && phase(round, data.now) === "Upcoming";
  const solo = round?.mode === "solo";
  const sprint = round?.mode === "sprint";
  const entry = round && entryFor(data, round, user);
  const keyless = !me.kattis && data.worker;
  const needsKattis =
    keyless && round?.judge === "kattis" && phase(round, data.now) !== "Finished";
  // Teammates only: your own missing key has its own button.
  const waiting =
    sprint && round?.judge === "kattis" && team && !mine
      ? data.members.filter((m) => m.team === team.id && m.id !== user && !m.kattis)
      : [];

  const tabs = round
    ? ["Problems", "Standings", "Insights"]
    : ["Rounds", "Teams", "Duels", "League", ...(admin ? ["Manage"] : [])];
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
  // Sent in time, no result yet. They still count, whenever it comes.
  const judging = data.runs.filter((r) => !r.upsolve && isJudging(r.verdict)).length;
  const canSync =
    entry?.playing &&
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
                  {judging > 0
                    ? endedJudging(judging)
                    : data.now < +new Date(round.ends) + 7200000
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
                  (upcoming
                    ? formats[round.mode][0]
                    : !entry?.playing
                      ? "Spectating"
                      : solo
                        ? me.name
                        : team?.name)}
              </span>
              {!upcoming && <span>· {judges[round.judge]}</span>}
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
      {round &&
        !upcoming &&
        !creating &&
        (needsKattis && entry?.playing ? (
          <KattisWarning onConnected={refresh}>
            This round is judged on Kattis. Connect your account to open the
            problems.
          </KattisWarning>
        ) : (
          <EntryNote entry={entry} />
        ))}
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
                  · {lasts(round)} · {round.count} problem{round.count === 1 ? "" : "s"} ·{" "}
                  {difficulty(round) && difficulty(round) + " · "}
                  <Judge judge={round.judge} />
                </h2>
                <p className="mt-1 text-muted">{formats[round.mode][2]}</p>
                {!sprint && (
                  <p className="mt-3">
                    No registration needed. Once it starts, submit any time
                    before it ends to take part.
                  </p>
                )}
                {!sprint && !entry?.playing && <EntryNote entry={entry} />}
                {needsKattis && (
                  <KattisWarning className="mt-3" onConnected={refresh}>
                    {sprint && team
                      ? "This round is judged on Kattis. Your team can’t register until you connect your account."
                      : "This round is judged on Kattis. Connect your account now, so you can open the problems as soon as it starts."}
                  </KattisWarning>
                )}
                {waiting.length > 0 && (
                  <p className="mt-3">
                    {waiting.map((m) => m.name).join(", ")} still{" "}
                    {waiting.length === 1 ? "has" : "have"} to connect Kattis
                    before {team!.name} can register. Each player adds their own
                    account.
                  </p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {!sprint ? null : me.captain ? (
                    <button
                      className={action}
                      onClick={() =>
                        run(mine ? "unregister" : "register", {
                          id: round.id,
                        })
                      }
                    >
                      {mine ? "Withdraw entry" : "Register team"}
                    </button>
                  ) : (
                    <p>
                      {team
                        ? "Your captain registers the team."
                        : "Join or create a team to register."}
                    </p>
                  )}
                  {admin && !moving && (
                    <button className={quiet} onClick={() => setMoving(true)}>
                      Reschedule
                    </button>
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
                {admin && moving && (
                  <Reschedule
                    round={round}
                    run={run}
                    close={() => setMoving(false)}
                  />
                )}
              </div>
              {sprint && (
                <h2 className="font-medium">
                  Registered teams ({scores.length})
                </h2>
              )}
              {scores.map((s) => (
                <div key={s.id} className="border-t border-line py-2">
                  <strong>{s.name}</strong>
                  {" · " +
                    data.players
                      .filter((p) => p.entry === s.id)
                      .map((p) => p.name)
                      .join(", ")}
                </div>
              ))}
            </>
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
              data={data}
              round={round}
              scores={scores}
              me={me.id}
              inspect={(id) => {
                setFocus(id);
                view("Insights");
              }}
            />
          ) : (
            <Board
              data={data}
              round={round}
              scores={scores}
              playing={!!entry?.playing}
              me={me.id}
            />
          )
        ) : tab === "Manage" && admin ? (
          <Manage me={me} data={data} run={run} />
        ) : tab === "Teams" ? (
          <Teams data={data} me={me} run={run} />
        ) : tab === "Duels" ? (
          <TeamDuels me={me.id} />
        ) : tab === "League" ? (
          <>
            <League data={data} teamId={me.team} me={me.id} />
            {leave}
          </>
        ) : (
          <Rounds data={data} keyless={keyless} onConnected={refresh} />
        )}
      </fieldset>
    </section>
  );
}
