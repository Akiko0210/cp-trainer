"use client";

import { useCallback, useEffect, useState } from "react";
import { ActionButton, BigClock, fmtClock, fmtDur, slotLetter, useNow } from "./arena-ui";
import { StatusPill } from "./BattlesPanel";
import { useGuildFetch, useGuildLive } from "./GuildLive";
import { Avatar, Crown, Medal, shortName } from "./guild-ui";
import LocalTime from "./LocalTime";
import Select from "./Select";
import Submissions from "./Submissions";
import { Card, Label } from "./ui";
import type { ContestPlayer, ContestProblem, GuildContest } from "@/lib/arena-queries";

/*
  Custom guild contests: N random problems in a chosen rating band, a shared
  clock, a live board. Problems come from the mirrored CF problemset and are
  picked at start against the final field, so nobody has seen theirs.

  The board rides the same live pipe as the leaderboard: every detected AC
  fires a solve event, this panel refetches. Solved cells use the AC green
  because they ARE accepted verdicts — the one place the colour rule wants it.
*/

type ContestsState = {
  open: GuildContest | null;
  recent: GuildContest[];
  detectable: boolean;
};

const DURATIONS = [30, 45, 60, 90, 120, 180] as const;
const RATINGS = Array.from({ length: 28 }, (_, i) => String(800 + i * 100));

export default function ContestPanel({ meId }: { meId: number }) {
  const guildFetch = useGuildFetch();
  const { version } = useGuildLive();
  const [state, setState] = useState<ContestsState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // create form
  const [count, setCount] = useState(4);
  const [lo, setLo] = useState(1000);
  const [hi, setHi] = useState(1600);
  const [minutes, setMinutes] = useState<number>(60);

  const load = useCallback(async () => {
    try {
      const res = await guildFetch("/api/guild/contests");
      if (res.ok) setState((await res.json()) as ContestsState);
    } catch {
      // Keep the last good state; the next event or expiry retries.
    }
  }, [guildFetch]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await guildFetch("/api/guild/contests");
        if (!res.ok || cancelled) return;
        setState((await res.json()) as ContestsState);
      } catch {
        // Transient failure — the next version bump retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [version, guildFetch]);

  const act = useCallback(
    async (url: string, body: Record<string, unknown>) => {
      setBusy(true);
      setError(null);
      try {
        const res = await guildFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (!res.ok) setError(data?.error ?? "That didn't work.");
        await load();
      } finally {
        setBusy(false);
      }
    },
    [load, guildFetch],
  );

  const open = state?.open ?? null;
  const ticking = open?.status === "active";
  const now = useNow(ticking);
  const endsMs = open?.ends_at ? new Date(open.ends_at).getTime() : null;
  const remaining = endsMs === null ? null : endsMs - now;

  // One refetch scheduled for the moment the clock lands — the server's
  // sweep flips the status; this panel never declares a contest over itself.
  useEffect(() => {
    if (!ticking || endsMs === null) return;
    const wait = endsMs - Date.now() + 500;
    if (wait <= 0) return;
    const t = setTimeout(() => void load(), wait);
    return () => clearTimeout(t);
  }, [ticking, endsMs, load]);

  if (!state) {
    return (
      <Card>
        <p className="text-sm text-muted">Loading…</p>
      </Card>
    );
  }

  const joined = open?.players.some((p) => p.user_id === meId) ?? false;
  const isCreator = open?.created_by === meId;

  return (
    <div className="space-y-6">
      <Card>
        {!state.detectable && (
          <p className="mb-3 text-sm text-muted">
            Contests need the sync worker — solves are detected from the
            Codeforces mirror, and nothing is watching it right now.
          </p>
        )}

        {/* ---- nothing open: the creator form ---- */}
        {!open && (
          <div>
            {/* The rules live in the page's subheader now, not here. */}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Select
                value={String(count)}
                onChange={(v) => setCount(Number(v))}
                ariaLabel="Number of problems"
                className="w-36"
                options={[2, 3, 4, 5, 6, 7, 8].map((n) => ({
                  value: String(n),
                  label: `${n} problems`,
                }))}
              />
              <div className="flex items-center gap-2">
                <span className="text-muted">rated</span>
                <Select
                  value={String(lo)}
                  onChange={(v) => setLo(Number(v))}
                  ariaLabel="Minimum rating"
                  className="w-24"
                  options={RATINGS.map((r) => ({ value: r, label: r }))}
                />
                <span className="text-muted">to</span>
                <Select
                  value={String(hi)}
                  onChange={(v) => setHi(Number(v))}
                  ariaLabel="Maximum rating"
                  className="w-24"
                  options={RATINGS.map((r) => ({ value: r, label: r }))}
                />
              </div>
              <Select
                value={String(minutes)}
                onChange={(v) => setMinutes(Number(v))}
                ariaLabel="Duration"
                className="w-28"
                options={DURATIONS.map((m) => ({ value: String(m), label: fmtDur(m * 60) }))}
              />
              <ActionButton
                disabled={busy || !state.detectable || lo > hi}
                onClick={() =>
                  void act("/api/guild/contests", {
                    problem_count: count,
                    rating_min: lo,
                    rating_max: hi,
                    duration_s: minutes * 60,
                  })
                }
              >
                Open a lobby
              </ActionButton>
            </div>
          </div>
        )}

        {/* ---- lobby ---- */}
        {open?.status === "lobby" && (
          <div>
            <ContestTitle
              contest={open}
              meta={`${open.problem_count} problems · ${fmtDur(open.duration_s)} · by ${shortName({ display_name: open.creator_name })}`}
            />
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {open.players.map((p) => (
                <span
                  key={p.user_id}
                  className={`flex max-w-full items-center gap-1.5 rounded-full border bg-page py-1 pl-1 pr-2.5 text-xs ${
                    p.user_id === meId ? "border-accent/60" : "border-line"
                  }`}
                >
                  <Avatar user={p} size={20} />
                  <span className="truncate">{shortName(p)}</span>
                </span>
              ))}
              <span className="text-xs text-muted">
                {open.players.length === 1 ? "1 player" : `${open.players.length} players`}
              </span>
            </div>
            <p className="mt-3 text-sm text-muted">
              {isCreator
                ? "Waiting for you to start it."
                : `Waiting for ${shortName({ display_name: open.creator_name })} to start it.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {!joined && (
                <ActionButton
                  disabled={busy}
                  onClick={() =>
                    void act(`/api/guild/contests/${open.id}`, { action: "join" })
                  }
                >
                  Join
                </ActionButton>
              )}
              {joined && !isCreator && (
                <ActionButton
                  tone="quiet"
                  disabled={busy}
                  onClick={() =>
                    void act(`/api/guild/contests/${open.id}`, { action: "leave" })
                  }
                >
                  Leave
                </ActionButton>
              )}
              {isCreator && (
                <>
                  <ActionButton
                    disabled={busy}
                    onClick={() =>
                      void act(`/api/guild/contests/${open.id}`, {
                        action: "start",
                      })
                    }
                  >
                    Start — reveal the problems
                  </ActionButton>
                  <ActionButton
                    tone="quiet"
                    disabled={busy}
                    onClick={() =>
                      void act(`/api/guild/contests/${open.id}`, {
                        action: "cancel",
                      })
                    }
                  >
                    Cancel
                  </ActionButton>
                </>
              )}
            </div>
          </div>
        )}

        {/* ---- active or finished: the board ---- */}
        {open?.status === "active" && (
          <ContestBoardView contest={open} meId={meId} remainingMs={remaining} />
        )}

        {error && (
          <p role="alert" className="mt-3 text-sm text-wa">
            {error}
          </p>
        )}
      </Card>

      {state.recent.length > 0 && (
        <section>
          <Label>Recent contests</Label>
          <div className="space-y-4">
            {state.recent.slice(0, 2).map((c) => (
              <Card key={c.id}>
                <ContestBoardView contest={c} meId={meId} />
              </Card>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ContestTitle({
  contest,
  meta,
  children,
}: {
  contest: GuildContest;
  meta: React.ReactNode;
  /** The clock, while it runs. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-lg font-semibold leading-tight [overflow-wrap:anywhere]">
            {contest.name}
          </h3>
          <StatusPill status={contest.status} />
        </div>
        <p className="mt-1 text-xs text-muted">{meta}</p>
      </div>
      {children}
    </div>
  );
}

function ContestBoardView({
  contest,
  meId,
  remainingMs,
}: {
  contest: GuildContest;
  meId: number;
  /** Present (and live) only while active. */
  remainingMs?: number | null;
}) {
  const { players, problems } = contest;
  const startMs = contest.started_at ? new Date(contest.started_at).getTime() : null;
  // First place is only a win once the clock has stopped and something was solved.
  const winnerId =
    contest.status === "finished" && players[0]?.solved > 0 ? players[0].user_id : null;
  const board = { players, problems, startMs, meId, winnerId };
  return (
    <div>
      <ContestTitle
        contest={contest}
        meta={
          <>
            {fmtDur(contest.duration_s)} ·{" "}
            {players.length === 1 ? "1 player" : `${players.length} players`}
            {contest.started_at && (
              <>
                {" · "}
                <LocalTime iso={contest.started_at} mode="dateTime" />
              </>
            )}
          </>
        }
      >
        {remainingMs != null && <BigClock ms={remainingMs} />}
      </ContestTitle>
      <WideBoard {...board} />
      <NarrowBoard {...board} />
      {contest.attempts && (
        <div className="mt-4">
          <Submissions items={contest.attempts} meId={meId} />
        </div>
      )}
    </div>
  );
}

type Board = {
  players: ContestPlayer[];
  problems: ContestProblem[];
  startMs: number | null;
  meId: number;
  winnerId: number | null;
};

/** Up to this many, problem columns keep one width, so contests line up. */
const FIXED_COLUMNS = 4;

/*
  Rank, player, solved and time come first and never change width, so those
  columns, and problem A after them, sit in the same place in every contest.
  Problem links go to Codeforces — solving happens there; this board only watches.
*/
function WideBoard({ players, problems, startMs, meId, winnerId }: Board) {
  const roomy = problems.length <= FIXED_COLUMNS;
  return (
    <div className="relative mt-4 hidden overflow-x-auto md:block">
      <table
        className="w-full table-fixed text-sm"
        style={{ minWidth: `${22 + problems.length * 4.25}rem` }}
      >
        <colgroup>
          <col className="w-11" />
          <col className="w-40 lg:w-48" />
          <col className="w-16" />
          <col className="w-20" />
          {problems.map((p) => (
            <col key={p.problem_id} className={roomy ? "w-20 lg:w-32 xl:w-42" : ""} />
          ))}
          {roomy && <col />}
        </colgroup>
        <thead>
          <tr className="text-left align-bottom text-xs text-muted">
            <th className="px-2 pb-2 font-semibold">#</th>
            <th className="px-2 pb-2 font-semibold">Player</th>
            <th className="px-2 pb-2 text-right font-semibold">Solved</th>
            <th className="px-2 pb-2 text-right font-semibold">Time</th>
            {problems.map((p) => (
              <th key={p.problem_id} className="px-1 pb-2 font-normal">
                <a
                  href={p.url}
                  target="_blank"
                  rel="noreferrer"
                  title={p.title}
                  className="group block rounded-lg px-1 text-center"
                >
                  <span className="num block">
                    <span className="font-bold text-ink">{slotLetter(p.ordering)}</span>
                    {p.rating && ` ${p.rating}`}
                  </span>
                  <span className="mt-0.5 block truncate text-ink group-hover:underline">
                    {p.title}
                  </span>
                </a>
              </th>
            ))}
            {roomy && <td />}
          </tr>
        </thead>
        <tbody>
          {players.map((player, i) => {
            const won = player.user_id === winnerId;
            return (
              <tr
                key={player.user_id}
                className={`border-t border-line ${player.user_id === meId ? "bg-accent-soft/50" : ""} ${
                  won ? "outline-2 -outline-offset-2 outline-accent" : ""
                }`}
              >
                <td className="px-2 py-2">
                  <Rank player={player} rank={i + 1} />
                </td>
                <td className="px-2 py-2">
                  <PlayerName player={player} won={won} />
                </td>
                <td className="num px-2 py-2 text-right text-base font-semibold">{player.solved}</td>
                <td className="num px-2 py-2 text-right text-muted">
                  {player.solved > 0 && fmtClock(player.penalty_s * 1000)}
                </td>
                {problems.map((p) => (
                  <td key={p.problem_id} className="px-1 py-1.5">
                    <Solve at={player.solved_at_ms[p.ordering]} startMs={startMs} />
                  </td>
                ))}
                {roomy && <td />}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** On a phone: the problems as a list, then each player with their cells below. */
function NarrowBoard({ players, problems, startMs, meId, winnerId }: Board) {
  return (
    <div className="mt-3 md:hidden">
      <ul className="divide-y divide-line border-y border-line text-sm">
        {problems.map((p) => (
          <li key={p.problem_id}>
            <a
              href={p.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-baseline gap-2.5 py-2 hover:underline"
            >
              <span className="num font-bold">{slotLetter(p.ordering)}</span>
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              {p.rating && <span className="num text-xs text-muted">{p.rating}</span>}
            </a>
          </li>
        ))}
      </ul>
      <ol className="mt-3 space-y-2">
        {players.map((player, i) => {
          const won = player.user_id === winnerId;
          return (
            <li
              key={player.user_id}
              className={`rounded-xl border-2 p-2.5 ${won ? "border-accent" : "border-line"} ${
                player.user_id === meId ? "bg-accent-soft/50" : ""
              }`}
            >
              <div className="flex items-center gap-2 text-sm">
                <Rank player={player} rank={i + 1} />
                <div className="min-w-0 flex-1">
                  <PlayerName player={player} won={won} />
                </div>
                <span className="shrink-0 text-xs text-muted">
                  <span className="num text-base font-semibold text-ink">{player.solved}</span> solved
                </span>
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1.5">
                {problems.map((p) => (
                  <div key={p.problem_id} className="text-center">
                    <span className="num block text-[11px] text-muted">{slotLetter(p.ordering)}</span>
                    <Solve at={player.solved_at_ms[p.ordering]} startMs={startMs} />
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A medal is for solving something, not for being one of three in the room. */
function Rank({ player, rank }: { player: ContestPlayer; rank: number }) {
  if (player.solved > 0) return <Medal rank={rank} size={26} />;
  return <span className="num grid size-[26px] shrink-0 place-items-center text-muted">{rank}</span>;
}

function PlayerName({ player, won }: { player: ContestPlayer; won: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar user={player} size={24} />
      <span title={player.display_name ?? undefined} className={`truncate ${won ? "font-semibold" : ""}`}>
        {shortName(player)}
      </span>
      {won && (
        <span className="shrink-0 text-accent-dk">
          <Crown size={14} />
          <span className="sr-only">Winner</span>
        </span>
      )}
    </span>
  );
}

function Solve({ at, startMs }: { at: number | null; startMs: number | null }) {
  // A genuine accepted verdict — the AC green is earned.
  return at && startMs ? (
    <span className="num block rounded-md bg-ac-soft py-1 text-center text-[13px] font-semibold text-ac">
      {fmtClock(at - startMs)}
    </span>
  ) : (
    <span className="block py-1 text-center text-[13px] text-muted">
      <span aria-hidden>·</span>
      <span className="sr-only">not solved</span>
    </span>
  );
}
