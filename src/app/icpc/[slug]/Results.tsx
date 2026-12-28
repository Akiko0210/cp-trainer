"use client";

import { useState } from "react";
import { Card, Label } from "@/components/ui";
import type { Contest, SetProblem } from "@/lib/icpc-queries";
import { MISTAKE_LABELS } from "@/lib/taxonomy";
import { Runs } from "./ContestRoom";
import Scoreboard, { letter } from "./Scoreboard";
import TagMistake from "./TagMistake";
import { useContest } from "./useContest";

/** How the last virtual contest on this set went. */
export default function Results({
  initial,
  problems,
}: {
  initial: Contest;
  problems: SetProblem[];
}) {
  // Still live: a verdict can arrive after the bell.
  const { contest } = useContest(initial);
  const [tagged, setTagged] = useState<Record<number, string[]>>(() => {
    const byProblem: Record<number, string[]> = {};
    for (const t of initial.tags) (byProblem[t.problem_id] ??= []).push(t.tag);
    return byProblem;
  });
  const mine = contest.board.find((row) => row.me)!;
  const judging = contest.runs.filter((r) => r.state !== "done").length;
  const missed = problems
    .map((p, i) => ({ ...p, letter: letter(i) }))
    .filter((p) => mine.cells[p.id] && mine.cells[p.id].minute == null);

  return (
    <Card className="mb-4">
      <Label>Your last contest</Label>
      <p className="num mb-4 text-sm text-muted">
        <b className="text-[28px] font-bold leading-none text-ink">{mine.solved}</b> of{" "}
        {problems.length} solved · {mine.penalty} penalty
        {contest.board.length > 1 && ` · place ${mine.place} of ${contest.board.length}`}
        {judging > 0 && ` · ${judging} still being judged`}
      </p>
      <Scoreboard rows={contest.board} problems={problems} />

      {missed.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <Label>Tried but not solved</Label>
          <ul className="flex flex-col gap-4">
            {missed.map((p) => (
              <li key={p.id} className="text-sm">
                <div className="mb-2 font-medium">
                  {p.letter}. {p.title}
                </div>
                {!tagged[p.id] ? (
                  <TagMistake
                    target={{ sessionId: contest.id, problemId: p.id }}
                    onDone={(tags) => setTagged((t) => ({ ...t, [p.id]: tags }))}
                  />
                ) : (
                  <span className="text-muted">
                    {tagged[p.id].map((t) => MISTAKE_LABELS[t] ?? t).join(", ") || "Skipped"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {contest.runs.length > 0 && (
        <details className="mt-5 border-t border-line pt-4 text-sm">
          <summary className="cursor-pointer text-muted">
            All submissions ({contest.runs.length})
          </summary>
          <Runs runs={contest.runs} problems={problems} className="mt-2" />
        </details>
      )}
    </Card>
  );
}
