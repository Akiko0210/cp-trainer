"use client";

import { useSavedGuildData } from "@/components/useGuildData";
import { DEFAULT_BOARD } from "@/components/Leaderboard";
import type { Standing } from "@/lib/guild-queries";

/* Reads the board below it, so the two can't disagree when the page is a saved copy. */
export default function StandingsSummary({ initial }: { initial: Standing[] }) {
  const { data } = useSavedGuildData<{ standings: Standing[] }>(DEFAULT_BOARD);
  const standings = data?.standings ?? initial;
  const solved30 = standings.reduce((n, s) => n + s.solved_30d, 0);
  const bestStreak = standings.reduce((n, s) => Math.max(n, s.streak), 0);
  return (
    <p className="num mt-2 text-xs text-muted">
      {solved30} solved in 30d
      <span className="font-sans"> · best streak </span>
      {bestStreak}
    </p>
  );
}
