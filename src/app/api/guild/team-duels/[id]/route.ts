import { NextResponse } from "next/server";
import { sweepArena, type ArenaError } from "@/lib/arena-queries";
import { getSessionUser } from "@/lib/auth";
import { getRequestGuild } from "@/lib/guild-queries";
import { markTeamDuelRead } from "@/lib/notification-queries";
import {
  acceptTeamDuel,
  cancelTeamDuel,
  concedeTeamDuel,
  declineTeamDuel,
  playingTeamDuel,
} from "@/lib/team-duels";
import { workerPost } from "@/lib/worker";

export const dynamic = "force-dynamic";

const moves = {
  accept: acceptTeamDuel,
  decline: declineTeamDuel,
  cancel: cancelTeamDuel,
  forfeit: concedeTeamDuel,
};

// POST { action: "accept" | "decline" | "cancel" | "forfeit" | "poke" }
// Every move checks in SQL that the viewer is on the right team. The id in the
// URL grants nothing by itself.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const guild = await getRequestGuild(user.id, req);
  if (!guild) {
    return NextResponse.json({ error: "You're not in a guild." }, { status: 404 });
  }
  const id = Number((await params).id);
  const action = (await req.json().catch(() => null))?.action;
  if (!Number.isSafeInteger(id)) {
    return NextResponse.json({ error: "That challenge is gone." }, { status: 404 });
  }
  await sweepArena(guild.id);

  if (action === "poke") {
    // "Check now" pulls the worker's next look forward. The Codeforces lock
    // meters what it costs, however often it is pressed.
    if (!(await playingTeamDuel(id, user.id))) {
      return NextResponse.json({ error: "No live duel to check." }, { status: 409 });
    }
    await workerPost(`/arena/poke?first=${user.id}`).catch(() => {});
    return NextResponse.json({ ok: true });
  }

  const result: { id: number; status: string } | ArenaError = Object.hasOwn(moves, action ?? "")
    ? await moves[action as keyof typeof moves](id, user.id)
    : { error: "Unknown action." };
  if ("error" in result) return NextResponse.json(result, { status: 409 });
  if (action === "accept" || action === "decline") await markTeamDuelRead(user.id, id);
  // Best effort: a worker that is restarting looks for live duels when it is back.
  if (result.status === "active") await workerPost("/arena/poke").catch(() => {});
  return NextResponse.json(result);
}
