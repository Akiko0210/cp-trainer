import type { ReactNode } from "react";
import type { DuelSide, TeamDuel } from "@/lib/team-duels";
import { guildMonogram } from "@/lib/guild-brand";
import { Crown, shortName } from "../guild-ui";
import css from "./VersusCard.module.css";

/* A team duel as a match poster: the two sides, and their record between them. */

/** The viewer's team is always on the left, in blue. */
export function sides(duel: TeamDuel): [DuelSide, DuelSide] {
  return duel.my_team === duel.opponent.id
    ? [duel.opponent, duel.challenger]
    : [duel.challenger, duel.opponent];
}

export default function VersusCard({ duel, children }: { duel: TeamDuel; children?: ReactNode }) {
  const [one, two] = sides(duel);
  const finished = duel.status === "finished";
  const scored = duel.mode === "bullet" && (finished || duel.status === "active");
  const panel = (s: DuelSide, look: string) => (
    <div
      aria-hidden
      className={[
        css.panel,
        look,
        finished && duel.winner_team === s.id ? css.won : "",
        finished && duel.winner_team !== null && duel.winner_team !== s.id ? css.lost : "",
      ].join(" ")}
    >
      <span className={`font-display font-bold ${css.ghost}`}>{guildMonogram(s.name)}</span>
      {/* Keyed by the score, so a change plays it again. */}
      {scored && s.points > 0 && !finished && <span key={s.points} className={css.flash} />}
    </div>
  );
  const team = (s: DuelSide, right: boolean) => (
    <div className={`flex min-w-0 flex-col ${right ? "items-end text-right" : ""}`}>
      <span className="flex h-5 items-center gap-1.5 text-[11px] font-semibold text-white/85">
        {finished && duel.winner_team === s.id && (
          <span className={`inline-flex items-center gap-1.5 text-white ${css.crown}`}>
            <Crown size={18} /> Winner
          </span>
        )}
        {duel.my_team === s.id && !(finished && duel.winner_team === s.id) && "Your team"}
      </span>
      <h3
        lang="en"
        className="font-display max-w-full text-[15px] font-bold leading-tight tracking-tight text-balance hyphens-auto [overflow-wrap:anywhere] sm:text-2xl"
      >
        {s.name}
      </h3>
      <p className="mt-1 max-w-full text-xs text-white/85 [overflow-wrap:anywhere]">
        {s.members.map((m) => shortName({ display_name: m.name })).join(", ")}
      </p>
      {scored && (
        <strong
          key={s.points}
          className={`num font-display mt-3 text-4xl font-bold leading-none sm:text-5xl ${css.score}`}
        >
          {s.points}
          <span className="sr-only"> points</span>
        </strong>
      )}
    </div>
  );
  return (
    <article
      aria-label={`${one.name} against ${two.name}`}
      className="@container overflow-hidden rounded-2xl border border-line bg-card"
    >
      <div className={css.poster}>
        {panel(one, css.one)}
        {panel(two, css.two)}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4 pb-5 pt-4 sm:gap-6 sm:px-6 sm:pb-7 sm:pt-6">
          {team(one, false)}
          <span className={`font-display text-4xl font-black leading-none sm:text-6xl ${css.vs}`}>VS</span>
          {team(two, true)}
        </div>
        <Record duel={duel} one={one} two={two} />
      </div>
      {children && <div className="p-4 sm:p-5">{children}</div>}
    </article>
  );
}

function Record({ duel, one, two }: { duel: TeamDuel; one: DuelSide; two: DuelSide }) {
  const { draws, last } = duel;
  const winner = last && [one, two].find((s) => s.id === last.winner);
  return (
    <div className="bg-black/35 px-4 py-2.5 text-center text-xs sm:px-6">
      {!last ? (
        <span className="font-semibold">First meeting</span>
      ) : (
        <>
          <span className="sr-only">
            {`Head to head: ${one.name} ${one.wins}, ${two.name} ${two.wins}. `}
          </span>
          <span aria-hidden className="num font-display text-base font-bold">
            {one.wins} – {two.wins}
          </span>
          <span className="ml-2.5 text-white/85 [overflow-wrap:anywhere]">
            {draws > 0 && `${draws} draw${draws === 1 ? "" : "s"} · `}
            {winner ? `last: ${winner.name} won` : "last: a draw"}
          </span>
        </>
      )}
    </div>
  );
}
