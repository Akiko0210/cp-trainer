/* Every submission in a live race: who sees it, and that the page is told. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { getContests, getMyDuel } from "../../src/lib/arena-queries.ts";
import { battleById } from "../../src/lib/battle-queries.ts";
import { acceptTeamDuel, createTeamDuel, getTeamDuels } from "../../src/lib/team-duels.ts";
import { DATABASE_URL } from "../../src/lib/db.ts";
import { submissionFeed } from "../../src/components/bootcamp/Board.tsx";
import { camp, one, pool, problems, problemsOf, q, startAgo, submit, uniq } from "../support/camp.mjs";

const listener = new pg.Client({ connectionString: DATABASE_URL });
const heard = [];
before(async () => {
  await listener.connect();
  listener.on("notification", (n) => heard.push(JSON.parse(n.payload)));
  await listener.query("listen standings");
});
after(async () => {
  await listener.end();
  await pool.end();
});

let next = Date.now() * 100;
/** A submission `s` seconds after the race began, five minutes ago. */
async function send(who, problem, verdict, s = 60, id = ++next) {
  await q(
    `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
     values($1,$2,now()-interval '5 minutes'+$3*interval '1 second',$4,'cf_api',$5)
     on conflict(user_id,source,external_submission_id) do update set verdict=excluded.verdict`,
    [who, problem, s, verdict, id],
  );
  return id;
}
/** The attempt events a guild heard while `work` ran. */
async function events(guild, work) {
  heard.length = 0;
  await work();
  // Notifications arrive in order, so once this one is here the rest are too.
  await q("select pg_notify('standings','{\"type\":\"done\"}')");
  while (!heard.some((e) => e.type === "done")) await new Promise((r) => setTimeout(r, 5));
  return heard.filter((e) => e.type === "attempt" && e.guild_id === guild);
}
const seen = (list) => list.map((a) => [a.user_id, a.verdict, a.label]);

async function duel(mode = "classic") {
  const c = await camp();
  const [a, b, spectator] = [await c.member(), await c.member(), await c.member()];
  const [p1, p2, other] = await problems(3);
  const { id } = await one(
    `insert into duels(guild_id,challenger_id,opponent_id,problem_id,status,mode,expires_at,started_at,deadline_at,bullet_start_rating,bullet_step)
     values($1,$2,$3,$4,'active',$5,now(),now()-interval '5 minutes',now()+interval '30 minutes',1000,100) returning id`,
    [c.guild, a, b, mode === "classic" ? p1 : null, mode],
  );
  if (mode === "bullet")
    await q(
      `insert into duel_rounds(duel_id,round_no,problem_id,target_rating,points,closed_at)
       values($1,1,$2,1000,1000,now()),($1,2,$3,1100,1100,null)`,
      [id, p1, p2],
    );
  return { c, id, a, b, spectator, p1, p2, other };
}

test("both teams in a team duel see each other's submissions, and nobody else does", async () => {
  const c = await camp();
  const [A, B] = [await c.team(), await c.team()];
  await problems(1, ["dp"], { rating: 1199 });
  const { id } = await createTeamDuel(c.guild, A.captain, B.id, { mode: "classic" });
  await acceptTeamDuel(id, B.captain);
  await q("update team_duels set started_at=now()-interval '5 minutes' where id=$1", [id]);
  const { problem_id } = await one("select problem_id from team_duel_rounds where duel_id=$1", [id]);
  const spectator = await c.member();
  assert.equal((await events(c.guild, () => send(spectator, problem_id, null))).length, 0);
  assert.equal((await events(c.guild, () => send(B.people[2], problem_id, null))).length, 1);
  for (const who of [...A.people, ...B.people]) {
    const [d] = await getTeamDuels(c.guild, who);
    assert.deepEqual(seen(d.attempts), [[B.people[2], null, null]]);
  }
  assert.deepEqual(await getTeamDuels(c.guild, spectator), []);
});

describe("duels", () => {
  test("both players see each other's submissions, from judging to the verdict", async () => {
    const { c, a, b, spectator, p1, other } = await duel();
    const views = async () => {
      const [mine, theirs] = [await getMyDuel(c.guild, a), await getMyDuel(c.guild, b)];
      assert.deepEqual(mine.attempts, theirs.attempts);
      return seen(mine.attempts);
    };
    assert.deepEqual(await views(), []);
    const id = await send(a, p1, null);
    assert.deepEqual(await views(), [[a, null, null]]);
    await send(a, p1, "TESTING", 60, id);
    await send(a, p1, "WRONG_ANSWER", 60, id);
    await send(b, p1, "TIME_LIMIT_EXCEEDED", 90);
    assert.deepEqual(await views(), [[b, "TIME_LIMIT_EXCEEDED", null], [a, "WRONG_ANSWER", null]], "newest first");
    await send(a, other, "WRONG_ANSWER", 95);
    await send(a, p1, "WRONG_ANSWER", -10);
    await send(spectator, p1, "WRONG_ANSWER", 100);
    assert.equal((await views()).length, 2, "not another problem, before the start, or someone else");
    assert.equal(await getMyDuel(c.guild, spectator), null);
  });

  test("a bullet duel names the round", async () => {
    const { c, a, b, p1, p2 } = await duel("bullet");
    await send(a, p1, "OK", 10);
    await send(b, p2, "WRONG_ANSWER", 20);
    assert.deepEqual(seen((await getMyDuel(c.guild, a)).attempts), [[b, "WRONG_ANSWER", "Round 2"], [a, "OK", "Round 1"]]);
  });

  test("the page is told once per change, and never which problem", async () => {
    const { c, a, spectator, p1, other } = await duel();
    let id;
    const told = await events(c.guild, async () => {
      id = await send(a, p1, null);
      await send(a, p1, "TESTING", 60, id);
      await send(a, p1, "TESTING", 60, id);
      await send(a, p1, "WRONG_ANSWER", 60, id);
      await send(a, other, "WRONG_ANSWER");
      await send(spectator, p1, "WRONG_ANSWER");
    });
    assert.deepEqual(told, Array(3).fill({ type: "attempt", guild_id: c.guild, user_id: a }));
    assert.deepEqual(await events(c.guild, () => send(a, p1, "OK", 60, id)), [], "a solve has its own event");
    assert.ok(heard.some((e) => e.type === "solve" && e.user_id === a));
  });

  test("nothing is announced once the race is over", async () => {
    const { c, id, a, p1 } = await duel();
    await q("update duels set status='finished',finished_at=now() where id=$1", [id]);
    assert.deepEqual(await events(c.guild, () => send(a, p1, "WRONG_ANSWER")), []);
    assert.equal((await getMyDuel(c.guild, a)).attempts, undefined);
  });
});

describe("contests", () => {
  test("players see every submission, spectators only the board", async () => {
    const c = await camp();
    const [a, b, spectator] = [await c.member(), await c.member(), await c.member()];
    const [p1, p2] = await problems(2);
    const { id } = await one(
      `insert into guild_contests(guild_id,name,status,problem_count,rating_min,rating_max,duration_s,started_at,ends_at)
       values($1,'C','active',2,800,1600,3600,now()-interval '5 minutes',now()+interval '55 minutes') returning id`,
      [c.guild],
    );
    await q("insert into guild_contest_problems values($1,$2,0),($1,$3,1)", [id, p1, p2]);
    await q("insert into guild_contest_players(contest_id,user_id) values($1,$2),($1,$3)", [id, a, b]);
    const told = await events(c.guild, async () => {
      await send(a, p2, "WRONG_ANSWER", 10);
      await send(b, p1, "TESTING", 20);
    });
    assert.equal(told.length, 2);
    const board = async (who) => (await getContests(c.guild, who)).open;
    assert.deepEqual(seen((await board(a)).attempts), [[b, "TESTING", "A"], [a, "WRONG_ANSWER", "B"]]);
    assert.equal((await board(spectator)).attempts, undefined);
    assert.equal((await board(spectator)).players.length, 2);
  });
});

describe("battles", () => {
  test("only the two people in a match see its submissions", async () => {
    const c = await camp();
    const [a, b, d] = [await c.member(), await c.member(), await c.member()];
    const [p1] = await problems(1);
    const { id } = await one(
      `insert into battles(guild_id,name,status,max_players,tier_base,duration_s,starts_at,ends_at)
       values($1,'B','active',4,800,3600,now()-interval '9 minutes',now()+interval '51 minutes') returning id`,
      [c.guild],
    );
    await q(
      `insert into battle_matches(battle_id,tier,target_rating,a_id,b_id,problem_id,started_at,deadline_at)
       values($1,1,800,$2,$3,$4,now()-interval '5 minutes',now()+interval '25 minutes')`,
      [id, a, b, p1],
    );
    const told = await events(c.guild, () => send(a, p1, "WRONG_ANSWER"));
    assert.deepEqual(told, [{ type: "attempt", guild_id: c.guild, user_id: a }]);
    assert.deepEqual(seen((await battleById(id, b)).attempts), [[a, "WRONG_ANSWER", null]]);
    assert.deepEqual((await battleById(id, d)).attempts, []);
  });
});

test("a round lists everyone's submissions with their team and problem", async () => {
  const c = await camp();
  const topics = [uniq("a"), uniq("b"), uniq("c")];
  for (const t of topics) await problems(20, [t]);
  const id = await c.round("marathon", { topics });
  await startAgo(id, 60);
  const [a, b] = [await c.member({ name: "Ann" }), await c.member({ name: "Bob" })];
  for (const [who, name] of [[a, "Reds"], [b, "Blues"]]) await c.act(who, "create", { name });
  await q("update camp_seats set joined_at=now()-interval '1 day' where user_id=any($1::bigint[])", [[a, b]]);
  const [p] = await problemsOf(id);
  await submit(id, a, p, 10, "WRONG_ANSWER");
  await submit(id, b, p, 20, null);
  const data = await c.view(a, id);
  const title = data.problems.find((x) => x.id === p).title;
  assert.deepEqual(
    submissionFeed(data, data.scores).map((s) => [s.name, s.verdict, s.label]),
    [["Bob", "TESTING", `Blues · ${title}`], ["Ann", "WRONG_ANSWER", `Reds · ${title}`]],
  );
});
