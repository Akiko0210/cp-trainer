import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { GUILD_KINDS, type GuildKind } from "@/lib/guild-kind";
import {
  ACTIVE_GUILD_COOKIE,
  createGuild,
  getGuildMembership,
  getMyGuild,
  getRequestGuild,
  guildIdFrom,
  joinByCode,
  leaveGuild,
  type Guild,
} from "@/lib/guild-queries";
import { joinTeam } from "@/lib/team-links";

export const dynamic = "force-dynamic";

function selectGuild(guild: Guild) {
  const response = NextResponse.json(guild);
  response.cookies.set(ACTIVE_GUILD_COOKIE, String(guild.id), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 365 * 24 * 60 * 60,
  });
  return response;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  return NextResponse.json(await getMyGuild(user.id));
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const body = (await req.json().catch(() => null)) ?? {};

  if (typeof body.code === "string" && body.code.trim()) {
    const result = await joinByCode(user.id, body.code);
    return "error" in result
      ? NextResponse.json(result, { status: result.unlinked ? 409 : 404 })
      : selectGuild(result);
  }

  // A team link's code: joins the guild and the team in one step.
  if (typeof body.team === "string" && body.team) {
    const result = await joinTeam(user.id, body.team);
    if ("error" in result) return NextResponse.json(result, { status: 409 });
    return selectGuild((await getGuildMembership(user.id, result.guild))!);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const tagline = typeof body.tagline === "string" ? body.tagline.trim() : undefined;
  const kind = body.kind ?? "club";
  if (name.length < 2 || name.length > 80 || (tagline && tagline.length > 120)) {
    return NextResponse.json({ error: "Enter an invite code or a guild name of 2–80 characters and an optional tagline up to 120 characters." }, { status: 400 });
  }
  if (typeof kind !== "string" || !Object.hasOwn(GUILD_KINDS, kind)) {
    return NextResponse.json({ error: "Choose Club or ICPC Bootcamp." }, { status: 400 });
  }
  const result = await createGuild(user.id, name, kind as GuildKind, tagline);
  return "error" in result ? NextResponse.json(result, { status: 409 }) : selectGuild(result);
}

export async function PATCH(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const id = guildIdFrom(body?.guildId);
  const guild = id === null ? null : await getGuildMembership(user.id, id);
  return guild
    ? selectGuild(guild)
    : NextResponse.json({ error: "You're not a member of that guild." }, { status: 404 });
}

export async function DELETE(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const guild = await getRequestGuild(user.id, req);
  if (!guild) return NextResponse.json({ error: "You're not a member of that guild." }, { status: 404 });

  await leaveGuild(user.id, guild.id);
  const jar = await cookies();
  if (jar.get(ACTIVE_GUILD_COOKIE)?.value === String(guild.id)) {
    jar.delete(ACTIVE_GUILD_COOKIE);
  }
  return NextResponse.json({ ok: true });
}
