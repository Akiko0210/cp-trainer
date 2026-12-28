"use client";

import { useState } from "react";
import type { Attempt } from "@/lib/arena-queries";
import LocalTime from "./LocalTime";

/*
  Every submission in a race, from everyone in it, newest first. Its first job is
  to answer "did mine register?": a row appears while the judge is still working
  and turns into the verdict when there is one.

  Green, red and amber are real verdicts here: AC, WA and TLE. Everything else,
  judging included, stays neutral.
*/

const RESULTS: Record<string, [string, string]> = {
  OK: ["Accepted", "text-ac"],
  WRONG_ANSWER: ["Wrong answer", "text-wa"],
  TIME_LIMIT_EXCEEDED: ["Time limit exceeded", "text-tle"],
};

function Result({ verdict }: { verdict: string | null }) {
  if (verdict === null || verdict === "TESTING")
    return (
      <span className="flex items-center gap-1.5 text-accent-dk">
        <span className="live-dot size-1.5 rounded-full bg-accent" aria-hidden />
        Received, judging…
      </span>
    );
  const words = verdict.replaceAll("_", " ").toLowerCase();
  const [text, color] = RESULTS[verdict] ?? [words[0].toUpperCase() + words.slice(1), "text-ink"];
  return <span className={color}>{text}</span>;
}

export default function Submissions({
  items,
  meId,
  first = 5,
  judge = "Codeforces",
}: {
  items: Attempt[];
  meId: number;
  /** How many to show before "Show more". */
  first?: number;
  judge?: string;
}) {
  const [all, setAll] = useState(false);
  return (
    <section aria-label="Submissions" className="rounded-xl border border-line bg-page p-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
          Submissions
        </h3>
        {items.length > first && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="text-xs font-medium text-accent-dk hover:underline"
          >
            {all ? "Show fewer" : "Show more"}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="mt-2 text-xs text-muted">
          None yet. Yours appears here a few seconds after you submit on {judge}.
        </p>
      ) : (
        <ul aria-live="polite" className="mt-1 divide-y divide-line">
          {items.slice(0, all ? undefined : first).map((a) => (
            <li key={`${a.user_id}-${a.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm">
              <span className="num shrink-0 text-xs text-muted">
                <LocalTime iso={a.submitted_at} mode="time" />
              </span>
              <span className="min-w-0 flex-1 sm:truncate">
                <span className={a.user_id === meId ? "font-semibold" : ""}>
                  {a.user_id === meId ? "You" : a.name}
                </span>
                {a.label && <span className="text-muted"> · {a.label}</span>}
              </span>
              <span className="shrink-0 text-xs font-medium">
                <Result verdict={a.verdict} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
