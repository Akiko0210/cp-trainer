import { redirect } from "next/navigation";
import GuildTabSync from "../GuildTabSync";
import GuildHeader from "../GuildHeader";
import GuildTabs from "@/components/GuildTabs";
import { getSessionUser } from "@/lib/auth";
import { getMyGuild } from "@/lib/guild-queries";

export const dynamic = "force-dynamic";

export default async function GuildHubLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();
  // Here rather than only in the pages: their loading states stream first, and a
  // redirect after that is a page that says "Loading…" before it moves on.
  if (!user) redirect("/signin");
  const guild = await getMyGuild(user.id);
  if (!guild) return children;
  const canInvite = guild.my_role === "leader" || guild.my_role === "officer";
  return (
    <div className="pt-4">
      <GuildTabSync activeId={guild.id} />
      <GuildHeader
        key={guild.id}
        id={guild.id}
        name={guild.name}
        slug={guild.slug}
        code={canInvite ? guild.invite_code : undefined}
      />
      <GuildTabs bootcamp={guild.kind === "icpc_bootcamp"} />
      {children}
    </div>
  );
}
