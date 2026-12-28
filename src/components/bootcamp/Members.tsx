import { useMemo } from "react";
import { TeamRow } from "./TeamRow";
import { guildHue } from "@/lib/guild-brand";
import type { CampData, Round } from "@/lib/bootcamp";

type Input = Pick<CampData, "members" | "teams" | "rounds" | "solvers">;

/** Everyone in the guild by problems solved, live rounds included. Equal counts
    share a place and are listed by who got there first. */
export function memberStandings(data: Input, mode: Round["mode"] | "all") {
  const rounds = new Set(
    data.rounds
      .filter((r) => mode === "all" || r.mode === mode)
      .map((r) => r.id),
  );
  const teams = new Map(data.teams.map((t) => [t.id, t.name]));
  const rows = data.members.map((m) => ({
    id: m.id,
    name: m.name,
    team: (m.team !== null && teams.get(m.team)) || null,
    rounds: 0,
    solves: 0,
    firsts: 0,
    last: 0,
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const s of data.solvers) {
    const row = byId.get(s.player);
    if (!row || !rounds.has(s.round)) continue;
    row.rounds++;
    row.solves += s.solves;
    row.firsts += s.firsts;
    if (s.last) row.last = Math.max(row.last, +new Date(s.last));
  }
  rows.sort(
    (a, b) =>
      b.solves - a.solves ||
      a.last - b.last ||
      a.name.localeCompare(b.name, "en"),
  );
  let place = 0;
  return rows.map((row, i) => {
    if (row.solves !== rows[i - 1]?.solves) place = i + 1;
    const tied = place !== i + 1 || row.solves === rows[i + 1]?.solves;
    return { ...row, place, tied };
  });
}

function TeamTag({ name }: { name: string }) {
  const hue = guildHue(name);
  return (
    <span
      title={"Team " + name}
      className="inline-block max-w-[80%] truncate rounded-full border px-2 py-0.5 align-middle text-[11px] leading-tight font-medium text-ink"
      style={{
        borderColor: `oklch(0.62 0.16 ${hue} / 0.45)`,
        backgroundColor: `oklch(0.62 0.16 ${hue} / 0.12)`,
      }}
    >
      <span className="sr-only">Team </span>
      {name}
    </span>
  );
}

export function Members({
  data,
  mode,
  me,
}: {
  data: CampData;
  mode: Round["mode"] | "all";
  me: number;
}) {
  const rows = useMemo(() => memberStandings(data, mode), [data, mode]);
  return (
    <ol aria-label="Member standings" className="@container space-y-1.5">
      {rows.map((m) => (
        <TeamRow
          key={m.id}
          name={m.name}
          place={m.solves > 0 ? m.place : undefined}
          tied={m.solves > 0 && m.tied}
          mine={m.id === me}
          detail={m.team ? <TeamTag name={m.team} /> : "No team"}
          metrics={[
            { label: "rounds", value: m.rounds },
            { label: "first solves", value: m.firsts },
          ]}
          score={{ label: "solved", value: m.solves }}
        />
      ))}
    </ol>
  );
}
