/* After the clock: a race waits for submissions sent in time, and nobody is stuck meanwhile. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  createDuel, forfeitDuel, getContests, getMyDuel, getWaitingDuels, sweepArena,
} from "../../src/lib/arena-queries.ts";
import { battleById, endWait } from "../../src/lib/battle-queries.ts";
import { BELL_GRACE_MS } from "../../src/lib/arena-rules.ts";
import { acceptTeamDuel, createTeamDuel, getTeamDuels } from "../../src/lib/team-duels.ts";
import { unbindCf } from "../../src/lib/cf-account.ts";
import { DATABASE_URL } from "../../src/lib/db.ts";
import { camp, one, pool, problems, problemsOf, q, startAgo, submit } from "../support/camp.mjs";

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
async function told(guild, type, work) {
  heard.length = 0;
  await work();
  await q("select pg_notify('standings','{\"type\":\"done\"}')");
  while (!heard.some((e) => e.type === "done")) await new Promise((r) => setTimeout(r, 5));
  return heard.filter((e) => e.type === type && e.guild_id === guild).length;
}

let next = Date.now() * 100;
/** A submission sent `s` seconds ago. */
async function send(who, problem, verdict, s) {
  const id = ++next;
  await q(
    `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
     values($1,$2,now()-$3*interval '1 second',$4,'cf_api',$5)`,
    [who, problem, s, verdict, id],
  );
  return id;
}
const judge = (id, verdict) =>
  q("update submissions set verdict=$2 where external_submission_id=$1", [id, verdict]);

test("the page and the database agree on how long after the clock a race may end", async () => {
  const { s } = await one("select extract(epoch from bell_grace())::int s");
  assert.equal(s * 1000, BELL_GRACE_MS);
});

describe("a duel whose time is up", () => {
  async function waiting() {
    const c = await camp("club");
    const [a, b, d] = [await c.member(), await c.member(), await c.member()];
    const [p] = await problems(1);
    const { id } = await one(
      `insert into duels(guild_id,challenger_id,opponent_id,problem_id,status,expires_at,started_at,deadline_at)
       values($1,$2,$3,$4,'active',now(),now()-interval '46 minutes',now()-interval '1 minute') returning id`,
      [c.guild, a, b, p],
    );
    const sub = await send(a, p, null, 70);
    await sweepArena(c.guild);
    return { c, a, b, d, p, id, sub };
  }

  test("waits, shows what is being judged, and is settled by the page alone", async () => {
    const { c, a, b, id, sub } = await waiting();
    const mine = await getMyDuel(c.guild, b);
    assert.deepEqual([mine.id, mine.status, mine.attempts.map((x) => x.verdict)], [id, "active", [null]]);
    await judge(sub, "OK");
    await sweepArena(c.guild);
    const done = await getMyDuel(c.guild, b);
    assert.deepEqual([done.status, done.finish_reason, done.winner_id], ["finished", "solve", a]);
  });

  test("leaves both players free to start another, which is then the one on screen", async () => {
    const { c, a, b, d, id, sub } = await waiting();
    const first = await createDuel(c.guild, a, d);
    assert.equal(first.error, undefined);
    assert.equal((await createDuel(c.guild, d, b)).error, "You already have a duel open. One at a time.");
    assert.equal((await createDuel(c.guild, b, a)).error, "They're already in a duel. Wait it out.");
    assert.equal((await getMyDuel(c.guild, a)).id, first.id);
    assert.equal((await getMyDuel(c.guild, b)).id, id);
    assert.deepEqual((await getWaitingDuels(c.guild, a)).map((x) => x.id), [id]);
    assert.deepEqual(await getWaitingDuels(c.guild, d), []);
    await judge(sub, "WRONG_ANSWER");
    await sweepArena(c.guild);
    assert.deepEqual(await getWaitingDuels(c.guild, a), []);
    assert.equal((await getMyDuel(c.guild, a)).id, first.id, "a result doesn't push the open one off the screen");
  });

  test("can still be conceded, and doesn't wait for an account that was unlinked", async () => {
    const one_ = await waiting();
    assert.equal((await forfeitDuel(one_.id, one_.b)).winner_id, one_.a);
    const two = await waiting();
    await unbindCf(two.a);
    await sweepArena(two.c.guild);
    assert.equal((await getMyDuel(two.c.guild, two.b)).finish_reason, "timeout");
  });
});

test("a team duel waits for any teammate's submission", async () => {
  const c = await camp();
  const [A, B] = [await c.team(), await c.team()];
  await problems(3, ["dp"], { rating: 1199 });
  const { id } = await createTeamDuel(c.guild, A.captain, B.id, { mode: "classic" });
  await acceptTeamDuel(id, B.captain);
  await q("update team_duels set started_at=now()-interval '46 minutes',deadline_at=now()-interval '1 minute' where id=$1", [id]);
  await q("update team_duel_rounds set opened_at=now()-interval '46 minutes' where duel_id=$1", [id]);
  const { problem_id: p } = await one("select problem_id from team_duel_rounds where duel_id=$1", [id]);
  const early = await send(A.people[2], p, "TESTING", 100);
  await send(B.people[1], p, "OK", 90);
  await sweepArena(c.guild);
  const view = async () => (await getTeamDuels(c.guild, A.captain)).find((d) => d.id === id);
  assert.equal((await view()).status, "active", "the other team's solve was later");
  await judge(early, "OK");
  await sweepArena(c.guild);
  const d = await view();
  assert.deepEqual([d.status, d.finish_reason, d.winner_team], ["finished", "solve", A.id]);
});

test("a contest counts what is still being judged, and tells the page when that changes", async () => {
  const c = await camp("club");
  const [a, b, spectator] = [await c.member(), await c.member(), await c.member()];
  const [p] = await problems(1);
  const { id } = await one(
    `insert into guild_contests(guild_id,name,status,problem_count,rating_min,rating_max,duration_s,started_at,ends_at)
     values($1,'C','active',1,800,1600,3600,now()-interval '61 minutes',now()-interval '1 minute') returning id`,
    [c.guild],
  );
  await q("insert into guild_contest_problems values($1,$2,0)", [id, p]);
  await q("insert into guild_contest_players(contest_id,user_id) values($1,$2),($1,$3)", [id, a, b]);
  await sweepArena(c.guild);
  const board = async (who) => (await getContests(c.guild, who)).recent[0];
  assert.deepEqual([(await board(a)).status, (await board(a)).judging], ["finished", 0]);

  let first, second;
  assert.equal(await told(c.guild, "attempt", async () => {
    first = await send(a, p, null, 90);
    second = await send(b, p, "TESTING", 80);
    await send(b, p, null, 30); // too late
  }), 2);
  assert.equal((await board(spectator)).judging, 2);
  assert.equal((await board(spectator)).attempts, undefined);
  assert.equal((await board(a)).attempts.length, 2);

  await judge(first, "OK");
  const after1 = await board(a);
  assert.deepEqual([after1.judging, after1.players[0].user_id, after1.players[0].solved], [1, a, 1]);
  assert.equal(await told(c.guild, "attempt", () => q("delete from submissions where external_submission_id=$1", [second])), 1);
  assert.equal((await board(a)).judging, 0);
  assert.equal((await board(a)).attempts, undefined);
});

test("only the host ends the wait in a battle", async () => {
  const c = await camp("club");
  const [a, b] = [await c.member(), await c.member()];
  const [p] = await problems(1);
  const { id } = await one(
    `insert into battles(guild_id,host_id,name,status,max_players,tier_base,duration_s,starts_at,ends_at)
     values($1,$2,'B','active',4,800,3600,now()-interval '59 minutes',now()-interval '1 second') returning id`,
    [c.guild, a],
  );
  const { id: match } = await one(
    `insert into battle_matches(battle_id,tier,target_rating,a_id,b_id,problem_id,started_at,deadline_at)
     values($1,1,800,$2,$3,$4,now()-interval '31 minutes',now()+interval '1 minute') returning id`,
    [id, a, b, p],
  );
  await q("insert into battle_players(battle_id,user_id,state,current_match_id) values($1,$2,'matched',$4),($1,$3,'matched',$4)", [id, a, b, match]);
  await send(b, p, null, 60);
  assert.equal((await endWait(id, c.guild, a)).error, "No match is waiting any more.", "its clock is still on");
  await q("update battle_matches set deadline_at=now()-interval '30 seconds' where id=$1", [match]);
  await sweepArena(c.guild);
  assert.equal((await battleById(id, a)).matches[0].status, "active");
  assert.equal((await endWait(id, c.guild, b)).error, "Only the host can end the wait.");
  const over = await endWait(id, c.guild, a);
  assert.deepEqual([over.status, over.matches[0].finish_reason, over.matches[0].winner_id], ["finished", "timeout", null]);
});

describe("a Bootcamp round", () => {
  /** An ICPC round that ended three hours ago, with one submission seen in time. */
  async function ended(verdict) {
    const c = await camp();
    await problems(20, ["late pool"]);
    const t = await c.team();
    const id = await c.round("icpc", {});
    await q("update camp_seats set joined_at=now()-interval '9 days' where guild_id=$1", [c.guild]);
    await startAgo(id, 295);
    const [p, other] = await problemsOf(id);
    const sub = await submit(id, t.captain, p, 290, verdict);
    await startAgo(id, 300 + 180);
    await q("update camp_attempts set sent=r.starts+interval '290 minutes' from camp_rounds r where r.id=round_id and round_id=$1", [id]);
    await q("update submissions s set submitted_at=a.sent from camp_attempts a where a.external_id=s.external_submission_id and s.external_submission_id=$1", [sub]);
    const verdicts = async () => (await c.view(t.captain, id)).runs.map((r) => r.verdict);
    return { c, t, id, p, other, sub, verdicts };
  }

  test("takes a late result hours after the end, but nothing new and no changes", async () => {
    const { t, c, id, other, sub, verdicts } = await ended(null);
    assert.deepEqual(await verdicts(), ["TESTING"]);
    assert.equal(await told(c.guild, "camp", () => judge(sub, "OK")), 1);
    assert.deepEqual(await verdicts(), ["OK"]);
    const { solves } = await one("select solves from camp_scores where round_id=$1", [id]);
    assert.equal(solves, 1);
    await judge(sub, "WRONG_ANSWER");
    assert.deepEqual(await verdicts(), ["OK"], "a rejudgment this late changes nothing");
    await submit(id, t.captain, other, 280);
    assert.deepEqual(await verdicts(), ["OK"], "nor does one nobody saw in time");
  });

  test("a member who left still gets the result, and a vanished submission stops judging", async () => {
    const left = await ended(null);
    await q("delete from guild_memberships where user_id=$1", [left.t.captain]);
    await judge(left.sub, "OK");
    assert.equal((await one("select verdict from camp_attempts where round_id=$1", [left.id])).verdict, "OK");

    const gone = await ended(null);
    assert.equal(await told(gone.c.guild, "camp", () => unbindCf(gone.t.captain)), 1);
    assert.deepEqual(await one("select count(*)::int n from camp_attempts where round_id=$1", [gone.id]), { n: 0 });

    const judged = await ended("WRONG_ANSWER");
    await unbindCf(judged.t.captain);
    assert.deepEqual(await one("select count(*)::int n from camp_attempts where round_id=$1", [judged.id]), { n: 1 }, "a real result stays");
  });
});
