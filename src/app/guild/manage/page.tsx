import { redirect } from "next/navigation";
import GuildDoor from "../GuildDoor";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function ManageGuildsPage() {
  if (!(await getSessionUser())) redirect("/signin");
  return (
    <>
      <a href="/guild" className="mt-6 inline-block text-sm text-accent-dk hover:underline">
        Back to guilds
      </a>
      <GuildDoor />
    </>
  );
}
