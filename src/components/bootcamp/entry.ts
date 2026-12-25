import type { CampData, Round } from "@/lib/bootcamp";

export type Entry = {
  /** The user's submissions count, or will as soon as they send one. */
  playing: boolean;
  note?: string;
  link?: { href: string; label: string };
};
const teams = { href: "/guild?view=teams", label: "Go to Teams" };

/**
 * Where the user stands in a round that needs no registration. The server
 * decides who enters (camp_enter in schema.sql). This only explains it.
 */
export function entryFor(data: CampData, round: Round, user: number): Entry {
  if (data.scores.some((s) => s.round_id === round.id && s.mine))
    return { playing: true };
  const over = +new Date(round.ends) <= data.now;
  const me = data.members.find((m) => m.id === user);
  if (round.mode === "sprint" || over || !me) return { playing: false };
  const entered = data.players.some((p) => p.player === user);
  const team = data.teams.find((t) => t.id === me.team);
  if (round.mode !== "solo" && !entered) {
    if (!team)
      return {
        playing: false,
        note: "Join a team of three to compete. You can start any time before the round ends.",
        link: teams,
      };
    if (data.scores.some((s) => s.round_id === round.id && s.team_id === team.id))
      return {
        playing: false,
        note: `${team.name} set its lineup with its first submission, so yours won’t count in this round.`,
      };
    const size = data.members.filter((m) => m.team === team.id).length;
    if (size < 3)
      return {
        playing: false,
        note: `${team.name} has ${size} of 3 members. Submissions count once the team is full.`,
        link: teams,
      };
  }
  if (round.judge === "cf" && !me.linked)
    return {
      playing: false,
      note: "Link your Codeforces handle so your submissions count.",
      link: { href: "/settings", label: "Open Settings" },
    };
  return {
    playing: true,
    note:
      (round.mode === "solo" || !team ? "You" : team.name) +
      " can join right now. Your first submission puts you on the leaderboard.",
  };
}
