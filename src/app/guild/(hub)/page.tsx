import { redirect } from "next/navigation";
import GuildList from "../GuildList";
import LeaveGuild from "../LeaveGuild";
import MemberStandings from "../MemberStandings";
import Bootcamp from "@/components/bootcamp/Bootcamp";
import { getCamp } from "@/lib/bootcamp";
import { getSessionUser } from "@/lib/auth";
import { workerConfigured } from "@/lib/env";
import { getMyGuild } from "@/lib/guild-queries";

export const dynamic = "force-dynamic";
export default async function GuildHome() {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  const guild = await getMyGuild(user.id);
  if (!guild) {
    return (
      <GuildList
        guilds={[]}
        activeId={null}
        linked={user.cf_handle !== null}
        syncsOnLink={workerConfigured()}
      />
    );
  }
  if (guild.kind === "icpc_bootcamp")
    return (
      <Bootcamp
        key={guild.id}
        guild={guild.id}
        user={user.id}
        initial={await getCamp(guild.id, user.id, null)}
        leave={<LeaveGuild guild={guild} />}
      />
    );
  return <MemberStandings user={user} guild={guild} />;
}
