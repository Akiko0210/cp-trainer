import type { ReactNode } from "react";
import { Medal } from "../guild-ui";
import { guildHue, guildMonogram } from "@/lib/guild-brand";

/* One row of a leaderboard. The league and the round standings share it. */

export function TeamMark({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full font-display text-xs font-semibold text-white"
      style={{ backgroundColor: "oklch(0.51 0.16 " + guildHue(name) + ")" }}
    >
      {guildMonogram(name)}
    </span>
  );
}

export function Metric({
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

export function TeamRow({
  id,
  name,
  place,
  tied = false,
  mine,
  badge,
  detail,
  detailTitle,
  metrics = [],
  score,
  active = false,
  expands,
  title,
  onClick,
}: {
  id?: string;
  name: string;
  /** Left out until the team has scored. */
  place?: number;
  tied?: boolean;
  mine: boolean;
  badge?: ReactNode;
  detail?: ReactNode;
  detailTitle?: string;
  /** Shown beside the score when there is room. */
  metrics?: { label: string; value: number }[];
  score: { label: string; value: number };
  active?: boolean;
  /** The id of the panel this row opens, if it opens one. */
  expands?: string;
  title?: string;
  /** Left out when there is nothing to open. */
  onClick?: () => void;
}) {
  const look =
    "flex w-full items-center gap-2 rounded-(--radius-card) border px-2.5 py-3 text-left sm:gap-3 sm:px-3 " +
    (active
      ? "border-accent bg-accent-soft"
      : mine
        ? "border-accent/70 bg-accent-soft/50"
        : "border-line bg-card");
  const content = (
    <>
      {place !== undefined ? (
        <>
          <span className="sr-only">{tied ? "Tied for rank" : "Rank"}</span>
          <Medal rank={place} />
        </>
      ) : (
        <span className="num w-7 shrink-0 text-center text-muted">—</span>
      )}
      <TeamMark name={name} />
      <span className="min-w-0 grow">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-medium" title={name}>
            {name}
          </span>
          {mine && <span className="text-xs text-accent-dk">You</span>}
          {badge}
        </span>
        {(detail || tied) && (
          <span className="mt-0.5 block truncate text-xs text-muted" title={detailTitle}>
            {tied && (detail ? "Tied · " : "Tied")}
            {detail}
          </span>
        )}
      </span>
      {metrics.length > 0 && (
        <span className="hidden shrink-0 items-end gap-5 text-right @[34rem]:flex">
          {metrics.map((m) => (
            <Metric key={m.label} {...m} />
          ))}
        </span>
      )}
      <span className="w-12 shrink-0 text-right sm:w-16">
        <Metric {...score} primary />
      </span>
      <svg
        aria-hidden
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className={
          "shrink-0 " + (!onClick ? "invisible" : active ? "text-accent-dk" : "text-muted")
        }
      >
        <path
          d="m6 3.5 4.5 4.5L6 12.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </>
  );
  return (
    <li>
      {onClick ? (
        <button
          type="button"
          id={id}
          title={title}
          aria-expanded={expands ? active : undefined}
          aria-controls={expands}
          onClick={onClick}
          className={
            look +
            " transition-colors hover:border-accent focus-visible:outline-offset-[-3px]" +
            (active || mine ? "" : " hover:bg-card-2")
          }
        >
          {content}
        </button>
      ) : (
        <div id={id} className={look}>
          {content}
        </div>
      )}
    </li>
  );
}
