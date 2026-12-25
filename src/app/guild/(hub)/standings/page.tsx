import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getMyGuild } from "@/lib/guild-queries";
import MemberStandings from "../../MemberStandings";
export default async function Page() {
  const user = await getSessionUser();
  const guild = user && (await getMyGuild(user.id));
  if (!user || !guild) redirect("/guild");
  return <MemberStandings user={user} guild={guild} />;
}
