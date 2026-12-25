import { notFound, redirect } from "next/navigation";
import Bootcamp from "@/components/bootcamp/Bootcamp";
import { getCamp } from "@/lib/bootcamp";
import { getSessionUser } from "@/lib/auth";
import { getMyGuild, guildIdFrom } from "@/lib/guild-queries";

export default async function RoundPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  const id = guildIdFrom((await params).id);
  const guild = await getMyGuild(user.id);
  if (!id || guild?.kind !== "icpc_bootcamp") notFound();
  const initial = await getCamp(guild.id, user.id, id);
  if (initial.selected !== id) notFound();
  return (
    <Bootcamp
      key={id}
      guild={guild.id}
      user={user.id}
      initial={initial}
      roundId={id}
    />
  );
}
