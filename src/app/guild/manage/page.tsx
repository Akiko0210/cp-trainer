import { redirect } from "next/navigation";
import GuildList from "../GuildList";
import { getSessionUser } from "@/lib/auth";
import { getMyGuild, listMyGuilds } from "@/lib/guild-queries";

export const dynamic = "force-dynamic";

export default async function ManageGuildsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  const [active, guilds] = await Promise.all([getMyGuild(user.id), listMyGuilds(user.id)]);
  return (
    <>
      {active && (
        <a href="/guild" className="mt-6 inline-block text-sm text-accent-dk hover:underline">
          Back to {active.name}
        </a>
      )}
      <GuildList guilds={guilds} activeId={active?.id ?? null} />
    </>
  );
}
