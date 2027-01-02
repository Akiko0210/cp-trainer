"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { armChime, requestNotifyPermission } from "@/lib/alerts";
import { BELL_GRACE_MS } from "@/lib/arena-rules";
import type { DuelSide, TeamDuel, TeamOption } from "@/lib/team-duels";
import {
  ActionButton,
  BigClock,
  fmtClock,
  fmtDur,
  LoadingCard,
  TimesUp,
  useAct,
  useNow,
  useRaceFloor,
} from "../arena-ui";
import DuelForm from "../DuelForm";
import { shortName } from "../guild-ui";
import { useGuildFetch, useGuildLive, useLiveHold } from "../GuildLive";
import { AlertsToggle, useArenaAlerts, useFeedAlerts, type FeedItem } from "../live-feed";
import Submissions from "../Submissions";
import { Toasts, useToasts } from "../Toast";
import { Card, Label } from "../ui";
import { VersusResult } from "../Versus";
import { TeamMark } from "./TeamRow";
import VersusCard, { sides } from "./VersusCard";

/*
  Team duels, on the Bootcamp page. The server decides everything. This shows it
  and refetches when the live stream says a duel moved, or a clock runs out.
*/

type State = {
  team: { id: number; name: string } | null;
  teams: TeamOption[];
  duels: TeamDuel[];
  detectable: boolean;
};

const DAY_MS = 86_400_000;
const url = "/api/guild/team-duels";

export default function TeamDuels({ me }: { me: number }) {
  const guildFetch = useGuildFetch();
  const { version, last, seq } = useGuildLive();
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const { toasts, push } = useToasts();

  const load = useCallback(async () => {
    try {
      const res = await guildFetch(url);
      if (res.ok) setState((await res.json()) as State);
      setFailed(!res.ok);
    } catch {
      setFailed(true);
    }
  }, [guildFetch]);
  useEffect(() => {
    // Off the render path, like every other panel's first load.
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [version, load]);
  // The next bullet problem opens for both teams at once, so don't wait for the
  // stream's coalesced version bump.
  useEffect(() => {
    if (seq === 0 || last?.type !== "team_duel") return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const { act, busy, error } = useAct(load);
  const duels = state?.duels ?? [];
  const racing = duels.some((d) => d.status === "active");
  const open = duels.filter((d) => d.status === "active" || d.status === "pending");
  const now = useNow(open.length > 0);
  useRaceFloor(racing, load);
  useLiveHold(racing);

  // Nothing announces a clock running out, so look again when the next one does.
  const bell = Math.min(
    ...open
      .map((d) =>
        d.status === "active" ? Date.parse(d.deadline_at!) + BELL_GRACE_MS : Date.parse(d.expires_at),
      )
      // One that is waiting for the judge mustn't hide the next clock.
      .filter((t) => t + 1000 > now),
  );
  useEffect(() => {
    const wait = bell - Date.now() + 500;
    if (!Number.isFinite(wait) || wait <= 0) return;
    const t = setTimeout(() => void load(), wait);
    return () => clearTimeout(t);
  }, [bell, load]);

  if (!state)
    return failed ? (
      <p role="alert">
        Couldn’t load duels.{" "}
        <button type="button" className="font-medium text-accent-dk hover:underline" onClick={() => void load()}>
          Try again
        </button>
      </p>
    ) : (
      <LoadingCard />
    );

  /** Taking part is the gesture that lets the race make a sound. */
  const arm = () => {
    armChime();
    requestNotifyPermission();
  };
  const move = (d: TeamDuel, action: string) => {
    if (action === "accept") arm();
    void act(`${url}/${d.id}`, { action });
  };
  const results = duels.filter((d) => d.status === "finished");
  // Your latest result keeps its poster for a day. The rest are a list.
  const latest = results.find(
    (d) => d.my_team !== null && now - Date.parse(d.finished_at!) < DAY_MS,
  );

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-wa">
          {error}
        </p>
      )}
      {open.map((d) =>
        d.status === "active" ? (
          <Live key={d.id} duel={d} me={me} now={now} busy={busy} push={push} move={move} />
        ) : (
          <VersusCard key={d.id} duel={d}>
            <Pending duel={d} now={now} busy={busy} move={move} />
          </VersusCard>
        ),
      )}
      {latest && (
        <VersusCard key={latest.id} duel={latest}>
          <Terms duel={latest} />
          <p className="mt-1 text-muted">{outcome(latest)}</p>
          <Rounds duel={latest} />
        </VersusCard>
      )}

      <Card>
        <h2 className="mb-3 font-medium">Challenge a team</h2>
        {!state.detectable && (
          <p className="mb-3 text-muted">
            Duels need the sync worker, and it isn’t running right now.
          </p>
        )}
        {!state.team ? (
          <p className="text-muted">
            <Link className="text-accent-dk hover:underline" href="/guild?view=teams">
              Join or create a team
            </Link>{" "}
            to challenge another one.
          </p>
        ) : state.teams.length === 0 ? (
          <p className="text-muted">There’s no other team here to challenge yet.</p>
        ) : (
          <>
            <DuelForm
              label="Choose a team"
              options={state.teams.map((t) => ({
                value: String(t.id),
                label: t.name,
                hint: !t.linked
                  ? "no Codeforces linked"
                  : t.wins + t.losses + t.draws > 0
                    ? `${t.wins}–${t.losses}`
                    : undefined,
              }))}
              disabled={busy || !state.detectable}
              onSend={(team_id, options) => {
                arm();
                void act(url, { team_id, ...options });
              }}
            />
            <p className="mt-2 text-xs text-muted">
              They have 24 hours to accept. The problems come from Codeforces, and nobody on either
              team has tried them.
            </p>
          </>
        )}
      </Card>

      {results.length > (latest ? 1 : 0) && (
        <div>
          <Label>Recent results</Label>
          <ul className="grid gap-3 lg:grid-cols-2">
            {results.filter((d) => d !== latest).map((d) => (
              <Result key={d.id} duel={d} />
            ))}
          </ul>
        </div>
      )}
      <Toasts items={toasts} />
    </div>
  );
}

function Terms({ duel }: { duel: TeamDuel }) {
  return (
    <p className="font-medium">
      {duel.mode === "bullet"
        ? `Bullet · ${fmtDur(duel.duration_s)} · from ${duel.bullet_start_rating}, +${duel.bullet_step} a round`
        : `Classic · ${fmtDur(duel.duration_s)} · one problem, first AC wins`}
    </p>
  );
}

function Pending({
  duel,
  now,
  busy,
  move,
}: {
  duel: TeamDuel;
  now: number;
  busy: boolean;
  move: (d: TeamDuel, action: string) => void;
}) {
  const asked = duel.my_team === duel.opponent.id;
  const left = Date.parse(duel.expires_at) - now;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <Terms duel={duel} />
        <p className="mt-1 text-muted">
          {asked ? "Time left to answer: " : `Waiting for ${duel.opponent.name}: `}
          <span className="num">{fmtClock(left)}</span>
        </p>
      </div>
      <div className="flex gap-2">
        {asked ? (
          <>
            <ActionButton disabled={busy || left <= 0} onClick={() => move(duel, "accept")}>
              Accept
            </ActionButton>
            <ActionButton tone="quiet" disabled={busy || left <= 0} onClick={() => move(duel, "decline")}>
              Decline
            </ActionButton>
          </>
        ) : (
          <ActionButton tone="quiet" disabled={busy || left <= 0} onClick={() => move(duel, "cancel")}>
            Withdraw
          </ActionButton>
        )}
      </div>
    </div>
  );
}

const teamName = (d: TeamDuel, id: number | null) =>
  id === d.challenger.id ? d.challenger.name : d.opponent.name;

/** Bullet's news. The start and the end arrive through the inbox instead. */
function feed(d: TeamDuel): FeedItem[] {
  if (d.mode !== "bullet") return [];
  return d.rounds.flatMap((r) => [
    {
      key: `t${d.id}-r${r.round_no}-open`,
      at: r.opened_at,
      text: `Round ${r.round_no} is up · ${r.points} pts · ${r.title}`,
      mine: false,
      loud: true,
    },
    ...(r.won_at
      ? [
          {
            key: `t${d.id}-r${r.round_no}-won`,
            at: r.won_at,
            text: `${shortName({ display_name: r.solver })} took round ${r.round_no} for ${teamName(d, r.winner_team)} (+${r.points})`,
            mine: r.winner_team === d.my_team,
            loud: true,
          },
        ]
      : []),
  ]);
}

function Live({
  duel,
  me,
  now,
  busy,
  push,
  move,
}: {
  duel: TeamDuel;
  me: number;
  now: number;
  busy: boolean;
  push: (text: string) => void;
  move: (d: TeamDuel, action: string) => void;
}) {
  const alerts = useArenaAlerts();
  const items = useMemo(() => feed(duel), [duel]);
  useFeedAlerts(items, { push, notify: alerts.enabled, title: "Team duel" });
  const [cooling, setCooling] = useState(false);
  const left = Date.parse(duel.deadline_at!) - now;
  const current = duel.rounds.find((r) => !r.closed_at);
  return (
    <VersusCard duel={duel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Terms duel={duel} />
        {left > 0 ? <BigClock ms={left} /> : <TimesUp attempts={duel.attempts} />}
      </div>
      {current && (
        <a
          key={current.round_no}
          href={current.url}
          target="_blank"
          rel="noreferrer"
          className="round-open mt-3 block rounded-xl border border-line bg-page p-4 transition-colors hover:border-accent/60"
        >
          {duel.mode === "bullet" && (
            <span className="flex items-baseline justify-between gap-3 text-xs font-semibold">
              <span className="text-accent-dk">Round {current.round_no}</span>
              <span className="num text-muted">{current.points} pts</span>
            </span>
          )}
          <span className="mt-1 block text-[15px] font-semibold">{current.title}</span>
          <span className="num mt-1 block text-xs text-muted">
            {current.rating ? `rated ${current.rating} · ` : ""}opens on Codeforces
          </span>
        </a>
      )}
      <div className="mt-3">
        <Submissions items={duel.attempts} meId={me} first={3} />
      </div>
      <Rounds duel={duel} />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-md text-xs text-muted">
          Submit on Codeforces as usual. A solve by anyone on your team counts, at the time
          Codeforces received it.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <AlertsToggle {...alerts} />
          <ActionButton
            tone="quiet"
            disabled={cooling}
            onClick={() => {
              setCooling(true);
              move(duel, "poke");
              setTimeout(() => setCooling(false), 3000);
            }}
          >
            {cooling ? "Checking…" : "Check now"}
          </ActionButton>
          <ActionButton
            tone="quiet"
            disabled={busy}
            onClick={() => {
              if (confirm("Concede for your whole team?")) move(duel, "forfeit");
            }}
          >
            Concede
          </ActionButton>
        </div>
      </div>
    </VersusCard>
  );
}

function Rounds({ duel }: { duel: TeamDuel }) {
  const closed = duel.rounds.filter((r) => r.closed_at).reverse();
  if (closed.length === 0) return null;
  return (
    <ol className="mt-3 space-y-1">
      {closed.map((r) => (
        <li key={r.round_no} className="flex flex-wrap items-baseline gap-x-2">
          {duel.mode === "bullet" && <span className="num w-5 shrink-0 text-muted">{r.round_no}</span>}
          <a href={r.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 hover:underline">
            {r.title}
          </a>
          <span className="text-xs text-muted">
            {r.winner_team === null
              ? "unsolved"
              : `${shortName({ display_name: r.solver })}, ${teamName(duel, r.winner_team)}`}
            {r.winner_team !== null && duel.mode === "bullet" && (
              <span className="num font-semibold text-ink"> +{r.points}</span>
            )}
          </span>
          {r.won_at && (
            // A genuine accepted verdict, so the AC green is earned.
            <span className="num text-xs text-ac">
              {fmtClock(Date.parse(r.won_at) - Date.parse(r.opened_at))}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

function outcome(d: TeamDuel): string {
  if (d.winner_team === null) return d.mode === "bullet" ? "Time! It’s a draw." : "Time ran out, so it’s a draw.";
  const winner = teamName(d, d.winner_team);
  if (d.finish_reason === "forfeit")
    return `${winner} wins. ${shortName({ display_name: d.acted_by })} conceded for ${teamName(
      d,
      d.winner_team === d.challenger.id ? d.opponent.id : d.challenger.id,
    )}.`;
  return d.finish_reason === "solve" ? `${winner} solved it first.` : `${winner} wins at the bell.`;
}

function Result({ duel }: { duel: TeamDuel }) {
  const [one, two] = sides(duel);
  const side = ({ id, name, points }: DuelSide) => ({ id, name, points, mark: <TeamMark name={name} /> });
  // A classic duel is a ladder of one round.
  const solved = duel.rounds.find((r) => r.won_at);
  return (
    <VersusResult
      one={side(one)}
      two={side(two)}
      winner={duel.winner_team}
      mode={duel.mode}
      durationS={duel.duration_s}
      finishedAt={duel.finished_at}
      conceded={duel.finish_reason === "forfeit"}
      solvedInMs={solved?.won_at ? Date.parse(solved.won_at) - Date.parse(solved.opened_at) : null}
    />
  );
}
