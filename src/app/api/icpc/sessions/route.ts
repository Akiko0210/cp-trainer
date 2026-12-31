import { NextResponse } from "next/server";
import { one } from "@/lib/db";
import { getOpenSession } from "@/lib/icpc-queries";
import { kattisConnected, kattisJudging } from "@/lib/kattis";
import { getCurrentUser } from "@/lib/queries";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "No user yet." }, { status: 404 });
  return NextResponse.json(await getOpenSession(user.id));
}

// Start a virtual contest over a set. One open session at a time (enforced by
// a partial unique index, so a double-click can't create two). It needs a Kattis
// key, except on a server that can't submit to Kattis for anyone.
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "No user yet." }, { status: 404 });
  const { setSlug, durationS } = await req.json().catch(() => ({}));
  if (!setSlug) {
    return NextResponse.json({ error: "setSlug required." }, { status: 400 });
  }
  const existing = await getOpenSession(user.id);
  if (existing) {
    return NextResponse.json(
      { error: "A contest is already running.", session: existing },
      { status: 409 },
    );
  }
  const set = await one<{ id: number }>(
    "select id from contest_sets where slug = $1",
    [setSlug],
  );
  if (!set) return NextResponse.json({ error: "Set not found." }, { status: 404 });
  if (!(await kattisConnected(user.id))) {
    const judging = await kattisJudging(user.id).catch(() => null);
    if (judging !== false)
      return NextResponse.json(
        {
          error: judging
            ? "Connect your Kattis account to start this contest."
            : "Couldn't check your Kattis account. Try again in a minute.",
        },
        { status: judging ? 409 : 503 },
      );
  }

  // Abandon any loose single-problem attempt so the contest board is clean.
  await one(
    `update attempts set ended_at = now(), outcome = 'gave_up'
     where user_id = $1 and ended_at is null`,
    [user.id],
  );

  const duration = Math.max(
    300,
    Math.min(6 * 3600, Number(durationS) || 5 * 3600),
  );
  // "do nothing" is a double-click: the partial unique index let the first one in.
  const session = await one(
    `insert into contest_sessions (user_id, set_id, duration_s)
     values ($1, $2, $3) on conflict (user_id) where ended_at is null do nothing
     returning id, started_at, duration_s`,
    [user.id, set.id, duration],
  );
  if (!session) {
    return NextResponse.json({ error: "A contest is already running." }, { status: 409 });
  }
  return NextResponse.json(session);
}
