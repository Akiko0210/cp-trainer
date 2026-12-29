import Leaderboard from "@/components/Leaderboard";
import LeaveGuild from "./LeaveGuild";
import StandingsSummary from "./StandingsSummary";
import {
  getGuildActivity,
  getStandings,
  type Guild,
} from "@/lib/guild-queries";
export default async function MemberStandings({
  user,
  guild,
}: {
  user: { id: number };
  guild: Guild;
}) {
  const [standings, activity] = await Promise.all([
    getStandings(guild.id, "elo"),
    getGuildActivity(guild.id, 12),
  ]);

  return (
    <div>
      <div className="mb-3">
        <h2 className="font-display text-[22px] font-semibold tracking-tight">
          Standings
        </h2>
        <p className="mt-1 text-sm text-muted">
          Ability is the calibrated Rasch estimate, which prices what you fail
          as well as what you clear — grinding easy problems can&apos;t move it.
        </p>
        <StandingsSummary initial={standings} />
      </div>
      <Leaderboard meId={user.id} initial={{ standings, activity }} />

      <div className="mt-10 border-t border-line pt-4">
        <LeaveGuild
          guildId={guild.id}
          name={guild.name}
          isLeader={guild.my_role === "leader"}
          lastMember={guild.member_count === 1}
        />
      </div>
    </div>
  );
}
