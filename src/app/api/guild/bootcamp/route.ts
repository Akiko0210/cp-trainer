import { after } from "next/server";
import { workerConfigured } from "@/lib/env";
import { workerPost } from "@/lib/worker";
import { q } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { CampError, getCamp, updateCamp } from "@/lib/bootcamp";
import { getGuildMembership, guildIdFrom } from "@/lib/guild-queries";
import { LEVEL_ORDER } from "@/lib/taxonomy";

// Publishing a Codeforces round waits while the worker checks every member.
export const maxDuration = 60;

async function handle(req: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const id = guildIdFrom(params.get("guild"));
  const guild = id && (await getGuildMembership(user.id, id));
  if (!guild || guild.kind !== "icpc_bootcamp")
    return Response.json({ error: "Bootcamp unavailable." }, { status: 404 });
  if (req.method === "GET" && params.has("sets")) {
    if (guild.my_role === "member") return Response.json([], { status: 403 });
    return Response.json(
      await q(
        // Regionals are listed by region, each contest series together. The form
        // starts a heading wherever the level or region changes.
        `select id,name,level,region from offered_sets where source='kattis'
         order by array_position($1::text[],level),
                  case when level='regional' then array_position($2::text[],region) end,
                  case when level='regional' then series end,
                  year desc,name`,
        [LEVEL_ORDER, ["Europe", "Asia", "North America"]],
      ),
    );
  }
  if (req.method === "GET")
    return Response.json(
      await getCamp(
        guild.id,
        user.id,
        guildIdFrom(params.get("round")),
        params.get("assignments") !== "0",
      ),
    );
  const body =
    req.headers.get("Content-Type")?.startsWith("application/json") &&
    (await req.json().catch(() => null));
  if (!body)
    return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    const result = await updateCamp(guild.id, user.id, body);
    if (result.selected && workerConfigured())
      after(async () => {
        await workerPost("/arena/poke").catch(() => null);
      });
    return Response.json(result);
  } catch (error) {
    if (error instanceof CampError)
      return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
export { handle as GET, handle as POST };
