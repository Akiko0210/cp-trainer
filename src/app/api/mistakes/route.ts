import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { getCurrentUser } from "@/lib/queries";
import { MISTAKE_TAGS } from "@/lib/taxonomy";

const VALID = new Set(MISTAKE_TAGS.map((t) => t.tag));

// One-tap post-mortem: a set of tags (fixed taxonomy, §6.2) + optional note,
// attached to an attempt the user owns. A virtual contest has no timer, so there
// the problem is named by { sessionId, problemId } and its attempt is made here.
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "No user yet." }, { status: 404 });
  const { sessionId, problemId, tags, note, ...body } = await req.json().catch(() => ({}));
  const clean = Array.isArray(tags) ? tags.filter((t) => VALID.has(t)) : [];
  const attemptId =
    body.attemptId ??
    (clean.length ? await contestAttempt(user.id, sessionId, problemId) : null);
  if (!attemptId || clean.length === 0) {
    return NextResponse.json(
      { error: "attemptId and at least one valid tag required." },
      { status: 400 },
    );
  }

  const owned = await pool.query(
    "select 1 from attempts where id = $1 and user_id = $2",
    [attemptId, user.id],
  );
  if (owned.rowCount === 0) {
    return NextResponse.json({ error: "Attempt not found." }, { status: 404 });
  }

  for (const tag of clean) {
    await pool.query(
      `insert into mistakes (attempt_id, tag, note) values ($1, $2, $3)`,
      [attemptId, tag, typeof note === "string" && note.trim() ? note.trim() : null],
    );
  }
  return NextResponse.json({ ok: true, count: clean.length });
}

async function contestAttempt(userId: number, sessionId: unknown, problemId: unknown) {
  if (!Number.isSafeInteger(sessionId) || !Number.isSafeInteger(problemId)) return null;
  const { rows } = await pool.query(
    `with contest as (
       select cs.id, cs.ended_at from contest_sessions cs
       join contest_set_problems sp on sp.set_id = cs.set_id and sp.problem_id = $3
       where cs.id = $2 and cs.user_id = $1 and cs.ended_at is not null
     ), existing as (
       select id from attempts where session_id = $2 and problem_id = $3 and user_id = $1
       order by id limit 1
     ), made as (
       insert into attempts (user_id, problem_id, started_at, ended_at, outcome, session_id)
       select $1, $3, ended_at, ended_at, 'gave_up', id from contest
       where not exists (select 1 from existing) returning id
     )
     select id from existing union all select id from made`,
    [userId, sessionId, problemId],
  );
  return rows[0]?.id ?? null;
}
