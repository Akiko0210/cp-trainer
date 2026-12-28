/* Two Bootcamp teams race each other: who wins, who may act, and who is told. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createDuel, getMyDuel, sweepArena } from "../../src/lib/arena-queries.ts";
import { listInbox } from "../../src/lib/notification-queries.ts";
import {
  acceptTeamDuel,
  cancelTeamDuel,
  concedeTeamDuel,
  createTeamDuel,
  declineTeamDuel,
  getChallengeable,
  getTeamDuels,
} from "../../src/lib/team-duels.ts";
import { camp, one, pool, problems, q, user } from "../support/camp.mjs";

after(() => pool.end());
// Enough for a whole ladder near the rating everyone here has by default.
before(() => problems(60, ["dp"], { rating: 1170 }));

const BULLET = { mode: "bullet", durationS: 900, startRating: 1200, step: 100 };
let next = Date.now() * 100;
/** A submission sent now, or at a given time. */
async function send(who, problem, { at, verdict = "OK", source = "cf_api", id = ++next } = {}) {
  await q(
    `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
     values($1,$2,coalesce($3::timestamptz,now()),$4,$5,$6)`,
    [who, problem, at ?? null, verdict, source, id],
  );
}
const row = (id) => one("select * from team_duels where id=$1", [id]);
const open = (id) => one("select * from team_duel_rounds where duel_id=$1 and closed_at is null", [id]);
const card = async (c, who, id) => (await getTeamDuels(c.guild, who)).find((d) => d.id === id);
const inbox = async (who, id) =>
  (await listInbox(who)).filter((r) => r.team_duel_id === id).map((r) => r.kind).reverse();

async function teams(c, a = 3, b = 3) {
  const people = (n) => Promise.all(Array.from({ length: n }, () => c.member()));
  return [await c.team(undefined, await people(a)), await c.team(undefined, await people(b))];
}
async function challenge(c, A, B, opts = { mode: "classic" }, who = A.people[0]) {
  const made = await createTeamDuel(c.guild, who, B.id, opts);
  assert.equal(made.status, "pending", made.error);
  return made.id;
}
async function start(c, A, B, opts) {
  const id = await challenge(c, A, B, opts);
  const started = await acceptTeamDuel(id, B.people.at(-1));
  assert.equal(started.status, "active", started.error);
  return id;
}
/** Move a live duel back in time, as if it began `s` seconds earlier. */
const age = (id, s) =>
  q(
    `with d as (update team_duels set started_at=started_at-$2*interval '1 second',
       deadline_at=deadline_at-$2*interval '1 second' where id=$1)
     update team_duel_rounds set opened_at=opened_at-$2*interval '1 second' where duel_id=$1`,
    [id, s],
  );
const secondsAgo = (s) => new Date(Date.now() - s * 1000).toISOString();

describe("classic", () => {
  test("a solve from any member wins it for the team", async () => {
    for (const member of [0, 1, 2]) {
      const c = await camp();
      const [A, B] = await teams(c);
      const id = await start(c, A, B);
      const { problem_id } = await open(id);
      await age(id, 60);
      await send(A.people[0], problem_id, { at: secondsAgo(50), verdict: "WRONG_ANSWER" });
      await send(B.people[member], problem_id, { at: secondsAgo(40) });
      await send(A.people[1], problem_id, { at: secondsAgo(30) });
      await sweepArena(c.guild);
      const d = await card(c, A.people[2], id);
      assert.deepEqual([d.status, d.finish_reason, d.winner_team], ["finished", "solve", B.id]);
      assert.equal((await one("select winner_id from team_duel_rounds where duel_id=$1", [id])).winner_id, B.people[member]);
    }
  });

  test("submission time decides, then the submission ID, however late we hear of it", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const id = await start(c, A, B);
    const { problem_id } = await open(id);
    await age(id, 60);
    const at = secondsAgo(30);
    await send(A.people[0], problem_id, { at, id: 9_000_000_002 + next });
    await send(B.people[0], problem_id, { at, id: 9_000_000_001 + next });
    await sweepArena(c.guild);
    assert.equal((await row(id)).winner_team, B.id);
  });

  test("time running out is a draw, unless we already hold a solve", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    // Other teams: two duels can draw the same problem, and a solve counts in both.
    const [C, D] = await teams(c);
    const [drawn, won] = [await start(c, A, B), await start(c, C, D)];
    for (const id of [drawn, won]) await age(id, 2800);
    const late = await open(drawn);
    await send(A.people[0], late.problem_id, { at: secondsAgo(30) }); // after the bell
    await send(C.people[1], (await open(won)).problem_id, { at: secondsAgo(200) });
    await sweepArena(c.guild);
    assert.deepEqual([(await row(drawn)).finish_reason, (await row(drawn)).winner_team], ["timeout", null]);
    assert.deepEqual([(await row(won)).finish_reason, (await row(won)).winner_team], ["solve", C.id]);
    assert.equal(await open(drawn), null);
  });

  test("marking a problem solved here wins nothing", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const id = await start(c, A, B);
    await send(A.people[0], (await open(id)).problem_id, { source: "timer" });
    await sweepArena(c.guild);
    assert.equal((await row(id)).status, "active");
  });
});

describe("bullet", () => {
  test("each round pays its rating, the next one is harder, and points decide", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const id = await start(c, A, B, BULLET);
    const seen = [];
    let owed = { [A.id]: 0, [B.id]: 0 };
    for (const [team, member] of [[A, 0], [B, 2], [A, 1]]) {
      const r = await open(id);
      seen.push([r.round_no, r.target_rating]);
      const { rating } = await one("select rating from problem_catalog where id=$1", [r.problem_id]);
      assert.equal(r.points, rating);
      owed[team.id] += rating;
      await send(team.people[member], r.problem_id);
      await sweepArena(c.guild);
    }
    assert.deepEqual(seen, [[1, 1200], [2, 1300], [3, 1400]]);
    const live = await card(c, B.people[0], id);
    assert.deepEqual([live.challenger.points, live.opponent.points], [owed[A.id], owed[B.id]]);
    assert.equal(new Set(live.rounds.map((r) => r.url + r.title)).size, 4);
    await age(id, 1000);
    await sweepArena(c.guild);
    const d = await row(id);
    assert.deepEqual([d.status, d.finish_reason, d.winner_team], ["finished", "timeout", A.id]);
    assert.equal(await open(id), null);
  });

  test("equal points is a draw", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const id = await start(c, A, B, BULLET);
    await age(id, 1000);
    await sweepArena(c.guild);
    assert.deepEqual([(await row(id)).status, (await row(id)).winner_team], ["finished", null]);
  });

  test("two sweeps at once open one round", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const id = await start(c, A, B, BULLET);
    const r = await open(id);
    await send(A.people[0], r.problem_id);
    await Promise.all(Array.from({ length: 6 }, () => sweepArena(c.guild)));
    assert.equal((await q("select from team_duel_rounds where duel_id=$1", [id])).length, 2);
  });

  test("bad settings are refused", async () => {
    const c = await camp();
    const [A, B] = await teams(c, 1, 1);
    for (const bad of [{ durationS: 60 }, { durationS: NaN }, { startRating: 700 }, { startRating: NaN }, { step: 75 }])
      assert.ok((await createTeamDuel(c.guild, A.people[0], B.id, { ...BULLET, ...bad })).error);
  });
});

describe("teams", () => {
  test("different sizes can play, three against one", async () => {
    const c = await camp();
    const [A, B] = await teams(c, 3, 1);
    const id = await start(c, A, B);
    const d = await card(c, B.people[0], id);
    assert.deepEqual([d.challenger.members.length, d.opponent.members.length], [3, 1]);
    const r = await open(id);
    await send(B.people[0], r.problem_id);
    await sweepArena(c.guild);
    assert.equal((await row(id)).winner_team, B.id);
  });

  test("the players are saved at the start: a leaver still counts, a newcomer doesn't", async () => {
    const c = await camp();
    const [A, B] = await teams(c, 2, 2);
    const id = await start(c, A, B);
    const r = await open(id);
    const newcomer = await c.member();
    await c.act(newcomer, "accept", { id: await c.invite(A.captain, newcomer) });
    await send(newcomer, r.problem_id);
    await sweepArena(c.guild);
    assert.equal((await row(id)).status, "active");
    assert.equal(await card(c, newcomer, id), undefined);
    assert.ok((await concedeTeamDuel(id, newcomer)).error);
    await q("delete from camp_seats where user_id=$1", [B.people[1]]);
    await send(B.people[1], r.problem_id);
    await sweepArena(c.guild);
    assert.equal((await row(id)).winner_team, B.id);
  });

  test("any member can challenge, answer, withdraw and concede, and nobody else can", async () => {
    const c = await camp();
    const [A, B] = await teams(c);
    const outsider = await c.member();
    const id = await challenge(c, A, B, undefined, A.people[2]);
    for (const move of [acceptTeamDuel, declineTeamDuel])
      for (const who of [outsider, A.people[0]]) assert.ok((await move(id, who)).error);
    assert.ok((await cancelTeamDuel(id, B.people[0])).error);
    assert.equal((await declineTeamDuel(id, B.people[2])).status, "declined");
    assert.ok((await acceptTeamDuel(id, B.people[0])).error);

    const again = await challenge(c, A, B);
    assert.equal((await cancelTeamDuel(again, A.people[1])).status, "cancelled");

    const live = await start(c, A, B, BULLET);
    assert.ok((await concedeTeamDuel(live, outsider)).error);
    assert.equal((await concedeTeamDuel(live, A.people[2])).status, "finished");
    const d = await row(live);
    assert.deepEqual([d.finish_reason, d.winner_team], ["forfeit", B.id]);
    assert.equal(await open(live), null);
    assert.ok((await concedeTeamDuel(live, B.people[0])).error);
  });

  test("a team can't challenge itself, another camp's team, or one that can't be detected", async () => {
    const c = await camp();
    const [A] = await teams(c, 1, 1);
    const [far] = await teams(await camp(), 1, 1);
    const silent = await c.team(undefined, [await c.member({ handle: null })]);
    for (const team of [A, far, silent])
      assert.ok((await createTeamDuel(c.guild, A.people[0], team.id, { mode: "classic" })).error);
    assert.ok((await createTeamDuel(c.guild, silent.people[0], A.id, { mode: "classic" })).error);
    assert.ok((await createTeamDuel(c.guild, await c.member(), A.id, { mode: "classic" })).error);
    const { team, teams: options } = await getChallengeable(c.guild, A.people[0]);
    assert.equal(team.id, A.id);
    assert.equal(options.find((t) => t.id === silent.id).linked, false);
    assert.ok(!options.some((t) => t.id === A.id || t.id === far.id));
  });

  test("a team that disbands takes its open challenges with it", async () => {
    const c = await camp();
    const [A, B] = await teams(c, 1, 1);
    const id = await challenge(c, A, B);
    await q("delete from camp_seats where user_id=$1", [B.people[0]]);
    assert.equal((await row(id)).status, "cancelled");
  });
});

test("a challenge waits 24 hours, then expires", async () => {
  const c = await camp();
  const [A, B] = await teams(c);
  const id = await challenge(c, A, B);
  const { hours } = await one("select extract(epoch from expires_at-created_at)/3600 hours from team_duels where id=$1", [id]);
  assert.equal(Number(hours), 24);
  const back = (h) =>
    q("update team_duels set created_at=created_at-$2*interval '1 hour',expires_at=expires_at-$2*interval '1 hour' where id=$1", [id, h]);
  await back(23.9);
  await sweepArena(c.guild);
  assert.equal((await row(id)).status, "pending");
  await back(0.2);
  assert.ok((await acceptTeamDuel(id, B.people[0])).error); // even before a sweep
  await sweepArena(c.guild);
  assert.equal((await row(id)).status, "expired");
  for (const who of A.people) assert.ok((await inbox(who, id)).includes("duel_expired"));
});

test("the same challenge is sent once, but any other can run beside it", async () => {
  const c = await camp();
  const [A, B] = await teams(c);
  await challenge(c, A, B);
  assert.ok((await createTeamDuel(c.guild, A.people[1], B.id, { mode: "classic" })).error);
  await challenge(c, A, B, BULLET);
  await challenge(c, A, B, { ...BULLET, step: 200 });
  await challenge(c, B, A);
});

test("a member can be in several races at once", async () => {
  const c = await camp();
  const [A, B] = await teams(c);
  const [me, rival] = [A.people[0], B.people[0]];
  // Neither a waiting challenge nor a live team duel keeps anyone from a duel.
  await challenge(c, A, B, BULLET);
  const first = await start(c, A, B);
  const solo = await createDuel(c.guild, me, rival);
  assert.equal(solo.status, "pending", solo.error);
  // And a duel, waiting or live, doesn't keep a team from another team duel.
  const second = await start(c, B, A);
  await q("update duels set status='active',started_at=now(),deadline_at=now()+interval '1 hour' where id=$1", [solo.id]);
  const third = await start(c, A, B);
  // One solve settles only the race it belongs to.
  const r = await open(first);
  await send(me, r.problem_id);
  await sweepArena(c.guild);
  assert.equal((await row(first)).winner_team, A.id);
  const same = async (id) => (await one("select problem_id from team_duel_rounds where duel_id=$1", [id])).problem_id === r.problem_id;
  for (const id of [second, third]) if (!(await same(id))) assert.equal((await row(id)).status, "active");
  assert.equal((await getMyDuel(c.guild, me)).status, "active");
});

test("a problem any one member has submitted to is never picked", async () => {
  const c = await camp();
  const [A, B] = await teams(c);
  const [left] = await problems(1, ["dp"], { rating: 1200 });
  const [first, second] = [await challenge(c, A, B), await challenge(c, A, B, BULLET)];
  // One snapshot, because other test files are adding problems meanwhile.
  const db = await pool.connect();
  try {
    await db.query("begin isolation level repeatable read");
    // Between them they have tried everything but one, and not all of it was accepted.
    const tried = (who, half, verdict) =>
      db.query(
        `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
         select $1,id,now()-interval '1 year',$2,'cf_api',id from problem_catalog where source='cf' and id<>$3 and id%2=$4`,
        [who, verdict, left, half],
      );
    await tried(A.people[2], 0, "WRONG_ANSWER");
    await tried(B.people[1], 1, "OK");
    const accept = async (id) =>
      (await db.query("select team_duel_accept($1,$2) as result", [id, B.people[0]])).rows[0].result;
    assert.equal(await accept(first), "started");
    const { rows } = await db.query("select problem_id from team_duel_rounds where duel_id=$1", [first]);
    assert.deepEqual(rows, [{ problem_id: left }]);

    await db.query(
      `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
       values($1,$2,now(),'COMPILATION_ERROR','cf_api',$2)`,
      [A.people[1], left],
    );
    assert.equal(await accept(second), "no_problem");
    // Refused, and the challenge is as it was.
    const after = await db.query(
      `select status,(select count(*)::int from team_duel_players where duel_id=d.id) players
         from team_duels d where id=$1`,
      [second],
    );
    assert.deepEqual(after.rows, [{ status: "pending", players: 0 }]);
  } finally {
    await db.query("rollback");
    db.release();
  }
});

test("head to head: first meeting, wins, draws, and who won last", async () => {
  const c = await camp();
  const [A, B] = await teams(c, 1, 1);
  const [C] = await teams(c, 1, 1);
  const first = await card(c, A.people[0], await challenge(c, A, B));
  assert.deepEqual([first.challenger.wins, first.opponent.wins, first.draws, first.last], [0, 0, 0, null]);
  assert.equal((await declineTeamDuel(first.id, B.people[0])).status, "declined"); // counts for nothing

  const lose = async (from, to, loser) => concedeTeamDuel(await start(c, from, to), loser.people[0]);
  await lose(A, B, B);
  await lose(B, A, B);
  await lose(A, B, A);
  await lose(A, C, A); // another opponent, another record
  const drawn = await start(c, A, B);
  await age(drawn, 2800);
  await sweepArena(c.guild);

  // The same record from either side of the card.
  const now = await card(c, A.people[0], await challenge(c, B, A));
  assert.deepEqual([now.challenger.wins, now.opponent.wins, now.draws, now.last], [1, 2, 1, { winner: null }]);
  await lose(A, B, B);
  const later = await card(c, A.people[0], now.id);
  assert.deepEqual([later.opponent.wins, later.last], [3, { winner: A.id }]);
  const option = (await getChallengeable(c.guild, A.people[0])).teams.find((t) => t.id === B.id);
  assert.deepEqual([option.wins, option.losses, option.draws], [3, 1, 1]);
});

test("each member is told once, and a live duel stays with its players", async () => {
  const c = await camp();
  const [A, B] = await teams(c);
  const spectator = await c.member();
  const id = await challenge(c, A, B);
  assert.deepEqual(await Promise.all(A.people.map((p) => inbox(p, id))), [[], ["duel_challenge"], ["duel_challenge"]]);
  assert.deepEqual(await Promise.all(B.people.map((p) => inbox(p, id))), [["duel_challenge"], ["duel_challenge"], ["duel_challenge"]]);
  const asked = async (who) => (await listInbox(who)).find((r) => r.team_duel_id === id && r.kind === "duel_challenge");
  assert.deepEqual([(await asked(B.people[0])).can_answer, (await asked(A.people[1])).can_answer], [true, false]);
  assert.equal((await asked(B.people[0])).challenger_name, A.name);

  await acceptTeamDuel(id, B.people[1]);
  assert.ok((await asked(B.people[2])).read_at, "an answered challenge waits on nobody");
  assert.equal(await card(c, spectator, id), undefined);
  assert.equal((await card(c, A.people[0], id)).rounds.length, 1);
  await concedeTeamDuel(id, A.people[0]);
  assert.deepEqual(await inbox(A.people[0], id), ["duel_accepted", "duel_finished"]);
  assert.deepEqual(await inbox(B.people[1], id), ["duel_challenge", "duel_finished"]);
  assert.deepEqual(await inbox(spectator, id), []);
  assert.equal((await card(c, spectator, id)).my_team, null);
});

test("a stranger to the Bootcamp sees nothing to challenge", async () => {
  const c = await camp();
  assert.deepEqual(await getChallengeable(c.guild, await user()), { team: null, teams: [] });
});
