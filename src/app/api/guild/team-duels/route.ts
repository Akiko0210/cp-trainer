import { NextResponse } from "next/server";
import { sweepArena } from "@/lib/arena-queries";
import { getSessionUser } from "@/lib/auth";
import { workerConfigured } from "@/lib/env";
import { getRequestGuild } from "@/lib/guild-queries";
import { createTeamDuel, getChallengeable, getTeamDuels } from "@/lib/team-duels";

export const dynamic = "force-dynamic";

/*
  GET  -> the viewer's team, who it could challenge, and the duels they may see.
  POST { team_id, mode?, duration_s?, start_rating?, step? } -> challenge a team.
          It waits 24 hours for an answer. The options are the same as a duel's.
*/
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const guild = await getRequestGuild(user.id, req);
  if (!guild) {
    return NextResponse.json({ error: "You're not in a guild." }, { status: 404 });
  }
  await sweepArena(guild.id);
  const [duels, options] = await Promise.all([
    getTeamDuels(guild.id, user.id),
    getChallengeable(guild.id, user.id),
  ]);
  return NextResponse.json(
    { duels, ...options, detectable: workerConfigured() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const guild = await getRequestGuild(user.id, req);
  if (!guild) {
    return NextResponse.json({ error: "You're not in a guild." }, { status: 404 });
  }
  if (!workerConfigured()) {
    // Nothing would notice a solve until the next full sync.
    return NextResponse.json({ error: "Duels need the sync worker running." }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const team = Number(body?.team_id);
  if (!Number.isSafeInteger(team)) {
    return NextResponse.json({ error: "Pick a team." }, { status: 400 });
  }
  await sweepArena(guild.id);
  const result = await createTeamDuel(guild.id, user.id, team, {
    mode: body.mode === "bullet" ? "bullet" : "classic",
    durationS: Number(body.duration_s),
    startRating: Number(body.start_rating),
    step: Number(body.step),
  });
  return NextResponse.json(result, { status: "error" in result ? 409 : 200 });
}
