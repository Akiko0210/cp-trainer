import { NextResponse } from "next/server";
import { one, q } from "@/lib/db";
import { closeSession, getContest, getOpenSession } from "@/lib/icpc-queries";
import { kattisJudging } from "@/lib/kattis";
import { getCurrentUser } from "@/lib/queries";

type Context = { params: Promise<{ id: string }> };
const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status });

/** The clock, scoreboard and submissions of one of your own contests. */
export async function GET(_req: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return fail("Sign in first.", 401);
  const id = Number((await params).id);
  const contest = Number.isSafeInteger(id) ? await getContest(user.id, id) : null;
  return contest ? NextResponse.json(contest) : fail("Contest not found.", 404);
}

/*
  { action: "end" }                  finish early
  { action: "solve", problemId }     mark a problem solved by hand, only on a server
                                     that can't submit to Kattis itself
  { action: "unsolve", problemId }   take that back
*/
export async function PATCH(req: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return fail("Sign in first.", 401);
  const id = Number((await params).id);
  const { action, problemId } = await req.json().catch(() => ({}));

  const open = await getOpenSession(user.id);
  if (open?.id !== id) return fail("This contest is over.", 409);

  if (action === "end") {
    await closeSession(user.id, id);
  } else if (action === "solve" || action === "unsolve") {
    const problem =
      Number.isSafeInteger(problemId) &&
      (await one(
        "select 1 from contest_set_problems where set_id = $1 and problem_id = $2",
        [open.set_id, problemId],
      ));
    if (!problem) return fail("That problem isn't in this contest.", 400);
    if (action === "solve") {
      const judging = await kattisJudging(user.id).catch(() => null);
      if (judging === null)
        return fail("Couldn't reach the Kattis judge. Try again in a minute.", 503);
      if (judging) return fail("Submit your solution here to get it judged.", 409);
      await solveByHand(user.id, id, problemId);
    } else await undoSolve(user.id, id, problemId);
  } else {
    return fail("Unknown action.", 400);
  }
  return NextResponse.json(await getContest(user.id, id));
}

async function solveByHand(userId: number, sessionId: number, problemId: number) {
  await q(
    `insert into attempts (user_id, problem_id, started_at, ended_at, outcome, session_id)
     select $1, $2, now(), now(), 'ac', $3
     where not exists (select 1 from attempts
       where session_id = $3 and problem_id = $2 and outcome = 'ac')`,
    [userId, problemId, sessionId],
  );
  // The same record "Mark solved" writes, so the problem counts as solved everywhere.
  await q(
    `insert into submissions
       (user_id, problem_id, verdict, submitted_at, source, external_submission_id)
     values ($1, $2, 'OK', now(), 'manual', $2)
     on conflict (user_id, source, external_submission_id) do nothing`,
    [userId, problemId],
  );
}

async function undoSolve(userId: number, sessionId: number, problemId: number) {
  await q(
    "delete from attempts where session_id = $1 and problem_id = $2 and outcome = 'ac'",
    [sessionId, problemId],
  );
  // A mark made before this contest stays.
  await q(
    `delete from submissions where user_id = $1 and problem_id = $2 and source = 'manual'
       and submitted_at >= (select started_at from contest_sessions where id = $3)`,
    [userId, problemId, sessionId],
  );
}
