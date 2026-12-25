import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getRequestGuild, rotateInviteCode } from "@/lib/guild-queries";

// Rotate a leaked code. Leaders and officers only — enforced in the query.
export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });

  const guild = await getRequestGuild(user.id, req);
  if (!guild) {
    return NextResponse.json({ error: "You're not in a guild." }, { status: 404 });
  }

  const code = await rotateInviteCode(guild.id, user.id);
  if (!code) {
    return NextResponse.json(
      { error: "Only leaders and officers can rotate the code." },
      { status: 403 },
    );
  }
  return NextResponse.json({ invite_code: code });
}
