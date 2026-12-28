"use client";

import { useCallback, useEffect, useState } from "react";
import type { Contest } from "@/lib/icpc-queries";

const WHILE_JUDGING_MS = 2500;
const SCOREBOARD_MS = 60_000;

/*
  A contest that keeps itself current: quickly while a submission is being
  judged, once a minute while there is someone to race, and otherwise not at
  all, so an idle contest makes no requests.
*/
export function useContest(initial: Contest) {
  const [contest, setContest] = useState(initial);
  // Counts answers, failed ones included, so each schedules the next.
  const [answers, setAnswers] = useState(0);
  const url = `/api/icpc/sessions/${initial.id}`;

  const refresh = useCallback(async () => {
    const res = await fetch(url).catch(() => null);
    if (res?.ok) setContest(await res.json());
    setAnswers((n) => n + 1);
  }, [url]);

  const act = useCallback(
    async (action: string, problemId?: number) => {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, problemId }),
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      if (!res?.ok) throw Error(body?.error ?? "Could not reach CP Trainer.");
      setContest(body);
      setAnswers((n) => n + 1);
    },
    [url],
  );

  const judging = contest.runs.some((r) => r.state !== "done");
  const racing = !contest.over && contest.board.length > 1;
  useEffect(() => {
    if (!judging && !racing) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(
        () => (document.visibilityState === "visible" ? void refresh() : wait()),
        judging ? WHILE_JUDGING_MS : SCOREBOARD_MS,
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [judging, racing, refresh, answers]);

  return { contest, answers, refresh, act };
}
