"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useGuildLive } from "../GuildLive";
import type { CampData, Round, Score } from "@/lib/bootcamp";
import {
  Schedule,
  Teams,
  action,
  box,
  label,
  formats,
  quiet,
  field,
  topic,
  type Command,
} from "./Controls";
import { Training, Manage } from "./Training";
import LocalTime from "../LocalTime";
import { Board, Insights } from "./Board";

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
function date(s: string) {
  return new Date(s).toISOString().slice(0, 16).replace("T", " ") + " UTC";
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
        <select
          aria-label="Competition type"
          value={mode}
          onChange={(e) => setMode(e.target.value)}
          className={field + " max-w-48"}
        >
          <option value="all">All team rounds</option>
          <option value="sprint">Sprint</option>
          <option value="marathon">Marathon</option>
          <option value="icpc">ICPC team</option>
        </select>
      </div>
      <p className="my-3 text-muted">
        Earn 10, 7 or 5 points for the top three places and 2 for any other
        scoring finish. Ties share points. Zero scores earn none. Results can
        update for two hours after the finish.
      </p>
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
const tabs = [
  "Rounds",
  "Teams",
  "League",
  "Insights",
  "Training",
  "Manage",
] as const;
type Tab = (typeof tabs)[number];
export default function Bootcamp({
  guild,
  user,
  initial,
}: {
  guild: number;
  user: number;
  initial: CampData;
}) {
  const [data, setData] = useState(initial);
  const [tab, setTab] = useState<Tab>(
    initial.rounds.length ? "Rounds" : "Teams",
  );
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [focus, setFocus] = useState<number>();
  const endpoint = "/api/guild/bootcamp?guild=" + guild;
  const { version } = useGuildLive();
  const previous = useRef(version);
  const selected = useRef(initial.selected);
  const request = useRef(0);
  const refresh = useCallback(
    async (id = selected.current) => {
      const sequence = ++request.current;
      selected.current = id;
      try {
        const response = await fetch(endpoint + (id ? "&round=" + id : ""));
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
          selected.current = next.selected;
          setData(next);
          setRefreshError("");
        }
      } catch (error) {
        if (request.current === sequence)
          setRefreshError(
            error instanceof Error &&
              error.message.startsWith("Failed to fetch")
              ? "Couldn’t reach the server to refresh this round."
              : error instanceof Error
                ? error.message
                : "Couldn’t refresh this round.",
          );
      }
    },
    [endpoint],
  );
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
        setTab("Rounds");
      }
      await refresh(result.selected);
      return true;
    } catch {
      setNotice("Connection interrupted. Refresh before trying again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const me = data.members.find((m) => m.id === user);
  if (!me) return <p>Please reopen your guild.</p>;
  const admin = me.role !== "member";
  const team = data.teams.find((t) => t.id === me.team);
  const invites = data.invitations.filter((i) => i.recipient === user).length;
  const round = data.rounds.find((r) => r.id === data.selected);
  const scores = data.scores.filter((s) => s.round_id === round?.id);
  const mine = scores.find((s) => s.mine);
  const upcoming = round && phase(round, data.now) === "Upcoming";
  const solo = round?.mode === "solo";
  const show = (id: number) => {
    setTab("Rounds");
    setFocus(undefined);
    void refresh(id);
  };
  return (
    <section className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className={label}>ICPC training</p>
          <h2 className="font-display text-2xl font-semibold">
            {team?.name ?? "Find your team"}
          </h2>
        </div>
        {admin && (
          <button className={action} onClick={() => setCreating(!creating)}>
            + New round
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1 overflow-x-auto border-b border-line">
        {tabs
          .filter((t) => t !== "Manage" || me.role !== "member")
          .map((t) => (
            <button
              key={t}
              className="shrink-0 border-b-2 border-transparent px-3 py-2 font-medium text-muted aria-pressed:border-accent aria-pressed:text-accent-dk"
              aria-pressed={!creating && tab === t}
              onClick={() => {
                setCreating(false);
                setTab(t);
                setNotice("");
              }}
            >
              {t}
              {t === "Teams" && invites ? " · " + invites : ""}
            </button>
          ))}
      </div>
      {refreshError && (
        <div role="status" className="rounded-xl bg-card p-3">
          {refreshError}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl bg-accent-soft p-3">
          {notice}
        </div>
      )}
      <fieldset
        className="min-w-0 space-y-4 disabled:opacity-70"
        disabled={busy}
      >
        {creating ? (
          <Schedule
            endpoint={endpoint}
            run={run}
            close={() => setCreating(false)}
          />
        ) : tab === "Manage" && admin ? (
          <Manage me={me} data={data} run={run} />
        ) : tab === "Teams" ? (
          <Teams data={data} me={me} run={run} />
        ) : tab === "League" ? (
          <League data={data} open={show} />
        ) : round ? (
          <>
            <div className="flex items-center gap-2">
              <select
                aria-label="Select round"
                className={field}
                value={round.id}
                onChange={(e) => {
                  setFocus(undefined);
                  void refresh(+e.target.value);
                }}
              >
                {data.rounds.map((r) => (
                  <option key={r.id} value={r.id}>
                    {phase(r, data.now)} · {r.title} · {formats[r.mode][0]} ·{" "}
                    {date(r.starts)}
                  </option>
                ))}
              </select>
              <button
                className={quiet}
                onClick={() => {
                  setNotice("");
                  void refresh();
                }}
              >
                Refresh
              </button>
            </div>
            {tab === "Training" ? (
              <Training
                key={round.id}
                round={round}
                scores={scores}
                data={data}
                admin={admin}
                run={run}
                change={(id) => void refresh(id)}
              />
            ) : tab === "Insights" ? (
              <Insights
                data={data}
                scores={scores}
                round={round}
                entry={focus}
                select={setFocus}
              />
            ) : (
              <>
                <div
                  className={box + " bg-linear-to-r from-accent-soft to-card"}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className={label}>
                        {formats[round.mode][0]} · {round.count} problems ·{" "}
                        {round.judge === "cf" ? "Codeforces" : "Kattis"}
                        {round.repeat_weekly ? " · Weekly" : ""}
                      </p>
                      <h3 className="mt-1 font-display text-2xl font-semibold">
                        {round.title}
                      </h3>
                    </div>
                    <div className="flex flex-col sm:text-right">
                      <span className={label}>
                        {upcoming
                          ? "Starts in"
                          : phase(round, data.now) === "Live"
                            ? "Time left"
                            : data.now < +new Date(round.ends) + 7200000
                              ? "Provisional"
                              : "Finished"}
                      </span>
                      {phase(round, data.now) !== "Finished" && (
                        <Countdown
                          key={data.now}
                          now={data.now}
                          target={
                            +new Date(upcoming ? round.starts : round.ends)
                          }
                        />
                      )}
                    </div>
                  </div>
                  <p className="mt-2">{formats[round.mode][2]}</p>
                  {round.mode === "marathon" && (
                    <p className="mt-2 font-medium text-accent-dk">
                      {round.topics.map(topic).join(" · ")}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-muted">
                    <LocalTime iso={new Date(round.starts).toISOString()} /> →{" "}
                    <LocalTime iso={new Date(round.ends).toISOString()} /> ·{" "}
                    {scores.length} registered
                    {mine ? " · " + mine.name + " entered" : ""}
                  </p>
                  {upcoming ? (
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
                              confirm(
                                "Cancel this round and any weekly repeats?",
                              )
                            )
                              void run("cancel", { id: round.id });
                          }}
                        >
                          Cancel round
                        </button>
                      )}
                      <p className="w-full text-xs text-muted">
                        Problems unlock at the start.{" "}
                        {round.judge === "cf"
                          ? "Link your Codeforces handles before registering."
                          : "Connect your own Kattis account in the editor."}
                      </p>
                    </div>
                  ) : (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {mine && round.judge === "cf" && data.worker && (
                        <button className={quiet} onClick={() => run("sync")}>
                          Sync my submissions
                        </button>
                      )}
                      <span className="text-xs text-muted">
                        {!mine
                          ? "Spectating · registration closed"
                          : round.judge === "cf"
                            ? "Submit on Codeforces with your registered handle. Any teammate can solve any problem."
                            : "Open a problem and submit from the CP Trainer editor."}
                      </span>
                    </div>
                  )}
                  {!data.worker && (
                    <p className="mt-3 text-xs font-medium">
                      Worker not configured. Live judging, on-demand sync and
                      weekly draws require the worker.
                    </p>
                  )}
                </div>
                {upcoming ? (
                  <div className={box}>
                    <h3 className="mb-2 font-semibold">
                      Registered {solo ? "players" : "teams"}
                    </h3>
                    {scores.map((s) => (
                      <div key={s.id} className="border-t border-line py-2">
                        <strong>{s.name}</strong> ·{" "}
                        {data.players
                          .filter((p) => p.entry === s.id)
                          .map((p) => p.name)
                          .join(", ")}
                      </div>
                    ))}
                    {!scores.length && "Registration is open."}
                  </div>
                ) : (
                  <Board
                    key={round.id}
                    data={data}
                    round={round}
                    scores={scores}
                    inspect={(id) => {
                      setFocus(id);
                      setTab("Insights");
                    }}
                  />
                )}
              </>
            )}
          </>
        ) : (
          <div className={box}>
            <h3 className="mb-2 text-lg font-semibold">No rounds scheduled</h3>
            {admin
              ? "Publish a sprint, a weekly marathon or an ICPC practice round."
              : "Leaders and officers can schedule rounds. Form your team while you wait."}
          </div>
        )}
      </fieldset>
    </section>
  );
}
