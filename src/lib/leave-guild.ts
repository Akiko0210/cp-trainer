import type { GuildKind } from "./guild-kind";

/* What leaving will do, said before it happens. Mirrors leaveGuild and the
   camp_departure / camp_leave_guild triggers. */
export function leaveEffects({
  kind,
  isLeader,
  members,
}: {
  kind: GuildKind;
  isLeader: boolean;
  members: number;
}): string[] {
  const effects: string[] = [];
  if (members <= 1) {
    effects.push("You're the only member, so the guild will be left empty.");
  } else if (isLeader) {
    effects.push(
      "Leadership passes to an officer, or to the longest-standing member if there isn't one.",
    );
  }
  if (kind === "icpc_bootcamp") {
    effects.push(
      "If you're on a team, you lose your place and the team is taken out of rounds that haven't started.",
    );
  }
  effects.push("You'll need an invite to come back.");
  return effects;
}
