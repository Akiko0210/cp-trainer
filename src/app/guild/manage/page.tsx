import { redirect } from "next/navigation";
import GuildList from "../GuildList";
import { getSessionUser } from "@/lib/auth";
import { workerConfigured } from "@/lib/env";
import { getMyGuild, listMyGuilds } from "@/lib/guild-queries";

export const dynamic = "force-dynamic";

export default async function ManageGuildsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  const [active, guilds] = await Promise.all([getMyGuild(user.id), listMyGuilds(user.id)]);
  return (
    <GuildList
      guilds={guilds}
      activeId={active?.id ?? null}
      linked={user.cf_handle !== null}
      syncsOnLink={workerConfigured()}
    />
  );
}
