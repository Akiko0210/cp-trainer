"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionButton,
  fmtClock,
  fmtDur,
  LoadingCard,
  TimesUp,
  useAct,
  useNow,
  useRaceFloor,
} from "./arena-ui";
import BulletDuelView from "./BulletDuelView";
import DuelForm from "./DuelForm";
import DuelVersus, { DuelResult, type Faces } from "./DuelVersus";
import { useGuildLive } from "./GuildLive";
import Submissions from "./Submissions";
import { Toasts, useToasts } from "./Toast";
import { Card, Label } from "./ui";
import { useGuildData } from "./useGuildData";
import { armChime, requestNotifyPermission } from "@/lib/alerts";
import type { Duel } from "@/lib/arena-queries";
import { BELL_GRACE_MS } from "@/lib/arena-rules";

/*
  Duels: challenge a guildmate. Classic — both get the same unseen problem,
  first accepted solution wins. Bullet — a clock and a ladder of problems,
  each round worth its problem's rating, most points at the bell. No rating,
  no stakes — the loser's mastery scores don't know it happened.

  State lives on the server; this panel only renders it and refetches when the
  live stream says a duel row (or a bullet round) moved. The countdowns are
  the one client-side thing, and when one runs out the panel refetches rather
  than declaring anything itself — the server's sweep is the referee.
*/

type Member = {
  user_id: number;
  display_name: string | null;
  github_login: string | null;
  avatar_url: string | null;
  cf_handle: string;
  cf_rating: number | null;
};

type DuelState = {
  duel: Duel | null;
  /** Mine whose time is up and that wait for the judge. */
  waiting: Duel[];
  recent: Duel[];
  members: Member[];
  detectable: boolean;
};

export default function DuelPanel({
  meId,
  myAvatar,
}: {
  meId: number;
  /** The member list is everyone else, so the viewer's own face comes separately. */
  myAvatar: string | null;
}) {
  const { live, last, seq } = useGuildLive();
  const { data: state, load } = useGuildData<DuelState>("/api/guild/duels");
  // A finished duel stays on screen until dismissed; remember which one was
  // waved away so it doesn't reappear on the next refetch.
  const [dismissedId, setDismissedId] = useState<number | null>(null);
  const { toasts, push } = useToasts();

  /*
    A bullet round closing is the one event where the 400ms coalesce in
    GuildLive is worth skipping: the next problem opens for both players in
    the same commit, and every tenth of a second is a head start for whoever
    repaints first. So an event about *this* duel refetches at once.
  */
  const duelIdRef = useRef<number | null>(null);
  useEffect(() => {
    duelIdRef.current = state?.duel?.id ?? null;
  }, [state]);
  useEffect(() => {
    if (seq === 0 || !last || last.type !== "duel") return;
    if (duelIdRef.current !== null && Number(last.duel_id) === duelIdRef.current) {
      void load();
    }
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const { act, busy, error } = useAct(load);

  /*
    Accepting or sending a challenge is the gesture that turns the loud
    alerts on for the race: ask for permission and arm the chime here, before
    the request — Safari treats the gesture as spent after the first await.
  */
  const arm = () => {
    armChime();
    requestNotifyPermission();
  };

  const duel =
    state?.duel && state.duel.id !== dismissedId ? state.duel : null;
  const ticking = duel?.status === "pending" || duel?.status === "active";
  const now = useNow(ticking);
  // A pending invite (either side) and a live race never wait on a reload.
  useRaceFloor(ticking, load);

  /*
    When the countdown crosses zero the truth changes server-side (the sweep
    marks it expired or timed out) but nothing pushes for an expiry — so
    schedule one refetch for the moment it lands.
  */
  const deadlineMs = duel
    ? new Date(
        duel.status === "pending" ? duel.expires_at : (duel.deadline_at ?? 0),
      ).getTime()
    : null;
  const remaining = deadlineMs === null ? null : deadlineMs - now;
  useEffect(() => {
    if (!ticking || deadlineMs === null) return;
    const grace = duel?.status === "active" ? BELL_GRACE_MS : 0;
    const wait = deadlineMs + grace - Date.now() + 500;
    if (wait <= 0) return;
    const t = setTimeout(() => void load(), wait);
    return () => clearTimeout(t);
  }, [ticking, deadlineMs, duel?.status, load]);
  // Nothing left to do in it but wait for the judge, so it holds nobody up.
  const timesUp = duel?.status === "active" && remaining !== null && remaining <= 0;

  const members = state?.members;
  const faces = useMemo<Faces>(
    () => new Map([[meId, myAvatar], ...(members ?? []).map((m) => [m.user_id, m.avatar_url] as const)]),
    [members, meId, myAvatar],
  );

  if (!state) return <LoadingCard />;

  const iAmChallenger = duel?.challenger_id === meId;
  const rival = duel
    ? iAmChallenger
      ? { name: duel.opponent_name }
      : { name: duel.challenger_name }
    : null;
  const myPoints = duel
    ? iAmChallenger
      ? duel.challenger_points
      : duel.opponent_points
    : 0;
  const theirPoints = duel
    ? iAmChallenger
      ? duel.opponent_points
      : duel.challenger_points
    : 0;

  // The one on screen above is not repeated in the list.
  const recent = state.recent.filter((d) => d.id !== duel?.id).slice(0, 6);
  const waiting = state.waiting.filter((d) => d.id !== duel?.id);
  const versus = duel && <DuelVersus duel={duel} meId={meId} faces={faces} />;

  return (
    <div className="space-y-6">
      <Card>
        {!state.detectable && (
          <p className="mb-3 text-sm text-muted">
            Duels need the sync worker — solves are detected from the Codeforces
            mirror, and nothing is watching it right now.
          </p>
        )}

        {/* ---- pending ---- */}
        {duel?.status === "pending" && (
          <div>
            {versus}
            <p className="mt-3 text-sm">
              {iAmChallenger ? (
                <>
                  Challenge sent to <strong>{rival?.name}</strong>. It expires in{" "}
                  <span className="num">{fmtClock(remaining ?? 0)}</span>.
                </>
              ) : (
                <>
                  <strong>{rival?.name}</strong> challenges you!{" "}
                  {duel.mode === "bullet"
                    ? "A bullet ladder — first AC takes each round, most points at the bell."
                    : "Same problem for both, first AC wins."}{" "}
                  Expires in <span className="num">{fmtClock(remaining ?? 0)}</span>.
                </>
              )}
            </p>
            {duel.mode === "bullet" && (
              <p className="mt-1 text-xs text-muted">
                Bullet · {fmtDur(duel.duration_s)} · from {duel.bullet_start_rating},
                +{duel.bullet_step} a round
              </p>
            )}
            <div className="mt-3 flex gap-2">
              {iAmChallenger ? (
                <ActionButton
                  tone="quiet"
                  disabled={busy}
                  onClick={() =>
                    void act(`/api/guild/duels/${duel.id}`, { action: "cancel" })
                  }
                >
                  Withdraw
                </ActionButton>
              ) : (
                <>
                  <ActionButton
                    disabled={busy}
                    onClick={() => {
                      arm();
                      void act(`/api/guild/duels/${duel.id}`, { action: "accept" });
                    }}
                  >
                    Accept — go!
                  </ActionButton>
                  <ActionButton
                    tone="quiet"
                    disabled={busy}
                    onClick={() =>
                      void act(`/api/guild/duels/${duel.id}`, { action: "decline" })
                    }
                  >
                    Decline
                  </ActionButton>
                </>
              )}
            </div>
          </div>
        )}

        {/* ---- active: the race ---- */}
        {duel?.status === "active" && duel.mode === "bullet" && (
          <BulletDuelView
            duel={duel}
            meId={meId}
            score={versus}
            remainingMs={remaining ?? 0}
            live={live}
            busy={busy}
            push={push}
            onForfeit={() =>
              void act(`/api/guild/duels/${duel.id}`, { action: "forfeit" })
            }
            onPoke={() =>
              void act(`/api/guild/duels/${duel.id}`, { action: "poke" })
            }
          />
        )}
        {duel?.status === "active" && duel.mode === "classic" && (
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-sm">
                You vs <strong>{rival?.name}</strong> — first AC wins.
              </p>
              {timesUp ? (
                <TimesUp attempts={duel.attempts ?? []} />
              ) : (
                <span className="num text-lg font-semibold" title="Time left">
                  {fmtClock(remaining ?? 0)}
                </span>
              )}
            </div>
            <div className="mt-3">{versus}</div>
            <a
              href={duel.problem_url ?? "#"}
              target="_blank"
              rel="noreferrer"
              className="mt-3 block rounded-xl border border-line bg-page p-4 transition-colors hover:border-accent/60"
            >
              <div className="text-[15px] font-semibold">
                {duel.problem_title ?? "The problem"}
              </div>
              <div className="num mt-1 text-xs text-muted">
                {duel.problem_rating ? `rated ${duel.problem_rating} · ` : ""}
                opens on Codeforces
              </div>
            </a>
            <div className="mt-3">
              <Submissions items={duel.attempts ?? []} meId={meId} />
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-xs text-muted">
                Submit on Codeforces as usual — the winner is picked from the
                judge&apos;s own clock, checked every few seconds.
              </p>
              <ActionButton
                tone="quiet"
                disabled={busy}
                onClick={() =>
                  void act(`/api/guild/duels/${duel.id}`, { action: "forfeit" })
                }
              >
                Concede
              </ActionButton>
            </div>
          </div>
        )}

        {/* ---- just finished ---- */}
        {duel?.status === "finished" && (
          <div>
            {versus}
            <p className="mt-3 text-sm">
              {duel.mode === "bullet" ? (
                duel.finish_reason === "forfeit" ? (
                  duel.winner_id === meId ? (
                    <>
                      <strong>You won</strong> — {rival?.name} conceded at{" "}
                      <span className="num">
                        {myPoints}–{theirPoints}
                      </span>
                      .
                    </>
                  ) : (
                    <>
                      <strong>{duel.winner_name}</strong> takes it — you conceded at{" "}
                      <span className="num">
                        {myPoints}–{theirPoints}
                      </span>
                      .
                    </>
                  )
                ) : duel.winner_id === null ? (
                  <>
                    Time! A draw,{" "}
                    <span className="num">
                      {myPoints}–{theirPoints}
                    </span>{" "}
                    over {duel.rounds_opened} round{duel.rounds_opened === 1 ? "" : "s"}.
                    Honourably.
                  </>
                ) : duel.winner_id === meId ? (
                  <>
                    Time! <strong>You won</strong>{" "}
                    <span className="num">
                      {myPoints}–{theirPoints}
                    </span>{" "}
                    over {duel.rounds_opened} round{duel.rounds_opened === 1 ? "" : "s"}.
                  </>
                ) : (
                  <>
                    Time! <strong>{duel.winner_name}</strong> wins{" "}
                    <span className="num">
                      {theirPoints}–{myPoints}
                    </span>{" "}
                    over {duel.rounds_opened} round{duel.rounds_opened === 1 ? "" : "s"}.
                    Rematch?
                  </>
                )
              ) : duel.finish_reason === "timeout" ? (
                <>
                  Time ran out — nobody cracked{" "}
                  <strong>{duel.problem_title}</strong>. A draw, honourably.
                </>
              ) : duel.winner_id === meId ? (
                <>
                  <strong>You won</strong>
                  {duel.finish_reason === "forfeit"
                    ? ` — ${rival?.name} conceded.`
                    : duel.winning_submitted_at && duel.started_at
                      ? ` — AC in ${fmtClock(
                          new Date(duel.winning_submitted_at).getTime() -
                            new Date(duel.started_at).getTime(),
                        )}.`
                      : "."}
                </>
              ) : (
                <>
                  <strong>{duel.winner_name}</strong> takes it
                  {duel.finish_reason === "forfeit"
                    ? " — you conceded."
                    : duel.winning_submitted_at && duel.started_at
                      ? ` — AC in ${fmtClock(
                          new Date(duel.winning_submitted_at).getTime() -
                            new Date(duel.started_at).getTime(),
                        )}. Rematch?`
                      : "."}
                </>
              )}
            </p>
            <div className="mt-3">
              <ActionButton tone="quiet" onClick={() => setDismissedId(duel.id)}>
                Done
              </ActionButton>
            </div>
          </div>
        )}

        {/* ---- no duel: pick a victim, pick a mode. Hidden rather than removed
             during one, so the last choices are still there for a rematch. One that
             only waits for the judge leaves you free to start the next. ---- */}
        <div hidden={!!duel && !timesUp} className={timesUp ? "mt-5 border-t border-line pt-5" : ""}>
          <DuelForm
            label="Choose an opponent"
            options={state.members.map((m) => ({
              value: String(m.user_id),
              label: m.display_name ?? m.github_login ?? m.cf_handle,
              hint: m.cf_rating ? String(m.cf_rating) : undefined,
            }))}
            disabled={busy || !state.detectable}
            onSend={(id, options) => {
              arm();
              void act("/api/guild/duels", { opponent_id: id, ...options });
            }}
          />
          {state.members.length === 0 && (
            <p className="mt-2 text-xs text-muted">
              Nobody else with a linked handle yet — duels need two.
            </p>
          )}
        </div>

        {waiting.map((d) => (
          <p key={d.id} className="mt-3 text-sm text-muted">
            Your duel with{" "}
            <strong className="text-ink">
              {d.challenger_id === meId ? d.opponent_name : d.challenger_name}
            </strong>
            : time&apos;s up, judging the last submission…
          </p>
        ))}

        {error && (
          <p role="alert" className="mt-3 text-sm text-wa">
            {error}
          </p>
        )}

        <Toasts items={toasts} />
      </Card>

      {/* ---- recent results ---- */}
      {recent.length > 0 && (
        <section>
          <Label>Recent duels</Label>
          <ul className="grid gap-3 lg:grid-cols-2">
            {recent.map((d) => (
              <DuelResult key={d.id} duel={d} meId={meId} faces={faces} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
