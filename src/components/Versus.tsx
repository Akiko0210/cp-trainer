import type { ReactNode } from "react";
import { fmtClock, fmtDur } from "./arena-ui";
import { Crown } from "./guild-ui";
import LocalTime from "./LocalTime";
import type { DuelMode } from "@/lib/arena-rules";

/*
  Two sides facing each other, for duels between people and between teams: the
  small, everyday version of the team duel poster (bootcamp/VersusCard). The
  winner gets the accent border. Not a verdict colour: winning is not an AC.
*/

export type VersusSide = { id: number; name: string; mark: ReactNode; points: number };

/** Badge over name, or beside it once the row is wide enough for both. */
function Side({ side, won, right }: { side: VersusSide; won: boolean; right?: boolean }) {
  return (
    <div
      className={`flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border-2 px-1 py-3 text-center @[30rem]:justify-start @[30rem]:gap-2.5 @[30rem]:px-3 ${
        right ? "@[30rem]:flex-row-reverse @[30rem]:text-right" : "@[30rem]:flex-row @[30rem]:text-left"
      } ${won ? "border-accent bg-accent-soft/50" : "border-line bg-page"}`}
    >
      <span className="relative shrink-0">
        {won && (
          <Crown size={16} className="absolute -top-2 left-1/2 -translate-x-1/2 text-accent-dk" />
        )}
        {side.mark}
      </span>
      <span
        lang="en"
        className={`min-w-0 max-w-full text-[13px] leading-tight hyphens-auto [overflow-wrap:anywhere] @[30rem]:text-sm ${
          won ? "font-semibold" : "font-medium"
        }`}
      >
        {side.name}
        {won && <span className="sr-only"> (winner)</span>}
      </span>
    </div>
  );
}

export default function Versus({
  one,
  two,
  winner,
  scored,
  live = false,
  children,
}: {
  one: VersusSide;
  two: VersusSide;
  /** The winning side's id, once there is one. */
  winner: number | null;
  /** Show points between them rather than "VS". */
  scored: boolean;
  /** The points can still change, so a change plays the pop. */
  live?: boolean;
  /** Shown under the score or "VS". */
  children?: ReactNode;
}) {
  // Keyed by its value, so a change remounts it and replays the animation.
  const points = (s: VersusSide) => (
    <span key={`${s.id}-${s.points}`} className={live ? "score-pop" : ""}>
      {s.points}
    </span>
  );
  return (
    <div className="@container grid grow">
      <div className="grid grid-cols-[minmax(0,1fr)_5.25rem_minmax(0,1fr)] items-stretch gap-1 @[25rem]:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] @[25rem]:gap-2">
        <Side side={one} won={winner === one.id} />
        <div className="flex flex-col items-center justify-center gap-1 text-center">
          {scored ? (
            <span
              className={`num font-display whitespace-nowrap text-sm font-semibold leading-none ${
                live ? "@[25rem]:text-2xl" : "@[25rem]:text-xl"
              }`}
            >
              {points(one)}
              <span className="text-muted">–</span>
              {points(two)}
            </span>
          ) : (
            <span className="font-display text-xl font-black italic leading-none tracking-tight text-muted">
              VS
            </span>
          )}
          {children && <span className="text-xs text-muted">{children}</span>}
        </div>
        <Side side={two} won={winner === two.id} right />
      </div>
    </div>
  );
}

/** A finished duel in a list: mode and date, then the two sides and how it ended. */
export function VersusResult({
  one,
  two,
  winner,
  mode,
  durationS,
  finishedAt,
  conceded,
  solvedInMs,
}: {
  one: VersusSide;
  two: VersusSide;
  winner: number | null;
  mode: DuelMode;
  durationS: number;
  finishedAt: string | null;
  conceded: boolean;
  /** Classic: how long the winning solve took. */
  solvedInMs: number | null;
}) {
  const bullet = mode === "bullet";
  return (
    <li className="flex flex-col rounded-(--radius-card) border border-line bg-card p-3 sm:p-4">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted">
        <span>
          <span className="font-semibold text-ink">{bullet ? "Bullet" : "Classic"}</span>
          {bullet && ` · ${fmtDur(durationS)}`}
        </span>
        {finishedAt && <LocalTime iso={finishedAt} mode="dateTime" />}
      </div>
      <Versus one={one} two={two} winner={winner} scored={bullet}>
        {conceded ? (
          "conceded"
        ) : winner === null ? (
          "draw"
        ) : !bullet && solvedInMs !== null ? (
          <>
            solved in{" "}
            <span className="num whitespace-nowrap font-semibold text-ink">{fmtClock(solvedInMs)}</span>
          </>
        ) : null}
      </Versus>
    </li>
  );
}
