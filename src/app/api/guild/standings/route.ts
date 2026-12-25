import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import {
  getGuildActivity,
  getRequestGuild,
  getStandings,
  type Board,
} from "@/lib/guild-queries";

export const dynamic = "force-dynamic";

/*
  Fetched on load and re-fetched when the live stream says something moved.

  The requested guild is checked against the viewer's memberships.
*/
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });

  const guild = await getRequestGuild(user.id, req);
  if (!guild) {
    return NextResponse.json({ error: "You're not in a guild." }, { status: 404 });
  }

  const url = new URL(req.url);
  const board = (url.searchParams.get("board") ?? "elo") as Board;
  const category = url.searchParams.get("category") ?? undefined;

  const [standings, activity] = await Promise.all([
    getStandings(guild.id, board, category),
    getGuildActivity(guild.id, 12),
  ]);

  return NextResponse.json(
    { standings, activity, board, category: category ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
