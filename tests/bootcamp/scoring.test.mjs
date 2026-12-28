import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { camp, one, pool, problems, problemsOf, q, scoresOf, startAgo, submit, uniq } from "../support/camp.mjs";

after(() => pool.end());
before(() => problems(60, ["scoring pool"]));
const MINUTES = { sprint: 60, icpc: 300, solo: 300, marathon: 10080 };

/** A live round and `n` full teams, begun `ago` minutes ago. Only sprints register. */
async function live(mode, n = 2, ago = 50) {
  const c = await camp();
  const teams = [];
  for (let i = 0; i < n; i++) teams.push(await c.team("Team " + "ABCDEFG"[i]));
  const fields = {};
  if (mode === "marathon") {
    fields.topics = [uniq("a"), uniq("b"), uniq("c")];
    for (const t of fields.topics) await problems(20, [t]);
  }
  const id = await c.round(mode, fields);
  if (mode === "sprint") for (const t of teams) await c.act(t.captain, "register", { id });
  await q("update camp_seats set joined_at=now()-interval '9 days' where guild_id=$1", [c.guild]);
  await startAgo(id, ago);
  const set = await problemsOf(id);
  const of = async (team) => (await scoresOf(id)).find((s) => s.team === team.id);
  return { c, id, set, teams, of };
}

describe("ICPC scoring", () => {
  test("penalty is minutes to Accepted plus 20 per earlier rejection by the team", async () => {
    const { id, set, teams: [a], of } = await live("icpc");
    await submit(id, a.people[0], set[0], 4, "WRONG_ANSWER");
    await submit(id, a.people[1], set[0], 8, "TIME_LIMIT_EXCEEDED");
    await submit(id, a.people[2], set[0], 37.9);
    const { solves, penalty, opening } = await of(a);
    assert.deepEqual({ solves, penalty, opening }, { solves: 1, penalty: 37 + 40, opening: 37 });
  });

  test("compile errors, judging, unsolved problems and later attempts cost nothing", async () => {
    const { id, set, teams: [a], of } = await live("icpc");
    await submit(id, a.captain, set[0], 1, "COMPILATION_ERROR");
    await submit(id, a.captain, set[0], 2, "TESTING");
    await submit(id, a.captain, set[0], 10);
    await submit(id, a.captain, set[0], 11, "WRONG_ANSWER");
    await submit(id, a.captain, set[1], 12, "WRONG_ANSWER");
    assert.deepEqual([(await of(a)).solves, (await of(a)).penalty], [1, 10]);
  });

  test("a problem counts once however many teammates solve it", async () => {
    const { id, set, teams: [a], of } = await live("icpc");
    for (const [i, who] of a.people.entries()) await submit(id, who, set[0], 10 + i);
    assert.deepEqual([(await of(a)).solves, (await of(a)).penalty], [1, 10]);
  });

  test("ranks by solves, then penalty, then earliest last solve, else shares the place", async () => {
    const { id, set, teams: [a, b, d, e] } = await live("icpc", 4);
    await submit(id, a.captain, set[0], 40);
    await submit(id, a.captain, set[1], 41); // two solves beat any penalty
    await submit(id, b.captain, set[0], 30);
    await submit(id, d.captain, set[0], 10, "WRONG_ANSWER");
    await submit(id, d.captain, set[0], 10.5); // same penalty (30), finished earlier
    await submit(id, e.captain, set[0], 31);
    const rows = await scoresOf(id);
    assert.deepEqual(rows.map((r) => r.team), [a.id, d.id, b.id, e.id]);
    assert.deepEqual(rows.map((r) => r.place), [1, 2, 3, 4]);
  });

  test("teams without a solve share last place and earn nothing", async () => {
    const { c, id, set, teams: [a, b, d] } = await live("icpc", 3);
    await submit(id, a.captain, set[0], 5);
    for (const t of [b, d]) await submit(id, t.captain, set[0], 6, "WRONG_ANSWER");
    const { scores } = await c.view(c.leader);
    assert.deepEqual(scores.map((s) => [s.place, s.points]), [[1, 10], [2, 0], [2, 0]]);
  });
});

describe("sprint scoring", () => {
  test("only the first team to solve a problem claims it", async () => {
    const { id, set, teams: [a, b], of } = await live("sprint");
    await submit(id, b.captain, set[0], 5);
    await submit(id, a.captain, set[0], 6);
    await submit(id, a.captain, set[1], 7);
    await submit(id, a.captain, set[2], 8);
    assert.deepEqual([(await of(a)).firsts, (await of(a)).solves, (await of(a)).place], [2, 3, 1]);
    assert.deepEqual([(await of(b)).firsts, (await of(b)).place], [1, 2]);
    assert.equal((await of(a)).penalty, 0);
  });

  test("more solves do not beat more claims", async () => {
    const { id, set, teams: [a, b], of } = await live("sprint");
    await submit(id, a.captain, set[0], 1);
    await submit(id, a.captain, set[1], 2);
    for (const p of [0, 1, 2]) await submit(id, b.captain, set[p], 10);
    assert.equal((await of(a)).place, 1);
    assert.equal((await of(b)).solves, 3);
  });

  test("a same-second tie goes to the lower submission id, whatever order they arrive in", async () => {
    const { id, set, teams: [a, b], of } = await live("sprint");
    const early = Date.now() * 1000;
    await submit(id, a.captain, set[0], 5, "OK", { external: early + 1 });
    await submit(id, b.captain, set[0], 5, "OK", { external: early });
    assert.equal((await of(b)).firsts, 1);
    assert.equal((await of(a)).firsts, 0);
  });

  test("a rejudged claim moves to the next team", async () => {
    const { id, set, teams: [a, b], of } = await live("sprint");
    const claim = await submit(id, a.captain, set[0], 5);
    await submit(id, b.captain, set[0], 9);
    assert.equal((await of(a)).firsts, 1);
    await q("update submissions set verdict='WRONG_ANSWER' where external_submission_id=$1", [claim]);
    assert.deepEqual([(await of(a)).firsts, (await of(b)).firsts], [0, 1]);
  });
});

describe("marathon scoring", () => {
  test("counts distinct solves, ignores penalties, and shares places", async () => {
    const { id, set, teams: [a, b, d] } = await live("marathon", 3);
    await submit(id, a.captain, set[0], 1, "WRONG_ANSWER");
    await submit(id, a.captain, set[0], 45);
    await submit(id, a.people[1], set[20], 46);
    await submit(id, b.captain, set[40], 2);
    await submit(id, b.captain, set[41], 3);
    await submit(id, d.captain, set[0], 4);
    const rows = await scoresOf(id);
    assert.deepEqual(rows.map((r) => [r.solves, r.penalty, r.place]), [[2, 0, 1], [2, 0, 1], [1, 0, 3]]);
  });
});

describe("league points", () => {
  test("are 10, 7, 5 then 2, and tied teams get the same", async () => {
    const { c, id, set, teams } = await live("marathon", 5);
    for (const [i, solves] of [4, 3, 3, 2, 1].entries())
      for (let p = 0; p < solves; p++) await submit(id, teams[i].captain, set[p], 5);
    const { scores } = await c.view(c.leader);
    assert.deepEqual(scores.map((s) => [s.place, s.points]), [[1, 10], [2, 7], [2, 7], [4, 2], [5, 2]]);
    const { c: c2, id: id2, set: set2, teams: t2 } = await live("marathon", 3);
    for (const [i, solves] of [3, 2, 1].entries())
      for (let p = 0; p < solves; p++) await submit(id2, t2[i].captain, set2[p], 5);
    assert.deepEqual((await c2.view(c2.leader)).scores.map((s) => s.points), [10, 7, 5]);
  });

  test("sprint points need a claim, not just a solve", async () => {
    const { c, id, set, teams: [a, b] } = await live("sprint");
    await submit(id, a.captain, set[0], 1);
    await submit(id, b.captain, set[0], 2);
    const { scores } = await c.view(c.leader);
    assert.equal(scores.find((s) => s.team_id === b.id).points, 0);
  });

  test("individual rounds are ranked but earn no team points", async () => {
    const c = await camp();
    const me = await c.member();
    const id = await c.round("solo");
    await startAgo(id, 30);
    await submit(id, me, (await problemsOf(id))[0], 5);
    const [score] = (await c.view(me)).scores;
    assert.deepEqual([score.place, score.solves, score.points, score.mine], [1, 1, 0, true]);
  });
});

describe("member solves", () => {
  test("go to the first teammate to solve, and leave out practice", async () => {
    const { c, id, set, teams: [a, b] } = await live("marathon");
    const [ann, ben, cat] = a.people;
    await submit(id, ben, set[0], 5);
    await submit(id, ann, set[0], 6); // the team already has it
    await submit(id, ann, set[1], 7);
    await submit(id, b.captain, set[1], 4);
    await submit(id, cat, set[2], 8, "WRONG_ANSWER");
    await submit(id, b.people[1], set[2], -1); // before the start
    const by = (rows) => Object.fromEntries(rows.map((s) => [s.player, [s.round, s.solves, s.firsts]]));
    assert.deepEqual(by((await c.view(c.leader)).solvers), {
      [ann]: [id, 1, 0], [ben]: [id, 1, 1], [cat]: [id, 0, 0], [b.captain]: [id, 1, 1],
    });
    assert.deepEqual((await c.view(c.leader, id)).solvers, [], "a round's own page does not load them");
    await q("update camp_rounds set cancelled=true where id=$1", [id]);
    assert.deepEqual((await c.view(c.leader)).solvers, []);
  });
});

describe("which submissions count", () => {
  for (const mode of ["sprint", "icpc", "marathon"])
    test(`${mode}: the start is inclusive and the end is not`, async () => {
      const { c, id, set, teams: [a], of } = await live(mode, 1, MINUTES[mode] + 1);
      await submit(id, a.captain, set[0], -0.01);
      await submit(id, a.captain, set[1], 0);
      await submit(id, a.captain, set[2], MINUTES[mode] - 0.01);
      await submit(id, a.captain, set[3], MINUTES[mode]);
      assert.equal((await of(a)).solves, 2);
      const { runs } = await c.view(a.captain, id);
      assert.deepEqual(runs.map((r) => [r.problem, r.upsolve]), [[set[1], false], [set[2], false], [set[3], true]]);
    });

  test("practice is recorded for seven days after the end, then ignored", async () => {
    const week = 7 * 1440;
    const { c, id, set, teams: [a], of } = await live("sprint", 1, 60 + week + 5);
    await submit(id, a.captain, set[0], 60 + week - 1);
    await submit(id, a.captain, set[1], 60 + week);
    const { runs } = await c.view(a.captain, id);
    assert.deepEqual(runs.map((r) => [r.problem, r.upsolve]), [[set[0], true]]);
    assert.equal((await of(a)).solves, 0);
  });

  test("a late mirror still scores within two hours of the end, not after", async () => {
    const late = await live("sprint", 1, 60 + 119);
    await submit(late.id, late.teams[0].captain, late.set[0], 30);
    assert.equal((await late.of(late.teams[0])).solves, 1);
    const tooLate = await live("sprint", 1, 60 + 121);
    await submit(tooLate.id, tooLate.teams[0].captain, tooLate.set[0], 30);
    assert.equal((await tooLate.of(tooLate.teams[0])).solves, 0);
  });

  test("other problems, members without a team and manual solves are ignored", async () => {
    const { c, id, set, teams: [a], of } = await live("icpc", 1);
    const [foreign] = await problems(1);
    await submit(id, a.captain, foreign, 5);
    await submit(id, await c.member(), set[0], 5);
    await submit(id, a.captain, set[1], 5, "OK", { source: "manual" });
    assert.equal(await of(a), undefined);
    assert.deepEqual((await c.view(a.captain, id)).runs, []);
  });

  test("switching Codeforces handles mid-round stops scoring; changing its case does not", async () => {
    const { id, set, teams: [a], of } = await live("icpc", 1);
    await q("update users set cf_handle=upper(cf_handle) where id=$1", [a.captain]);
    await submit(id, a.captain, set[0], 5);
    await q("update users set cf_handle=$2 where id=$1", [a.captain, uniq("smurf_")]);
    await submit(id, a.captain, set[1], 6);
    assert.equal((await of(a)).solves, 1);
  });

  test("members who left the guild stop scoring, and their earlier solves stand", async () => {
    const { c, id, set, teams: [a], of } = await live("icpc", 1);
    await submit(id, a.people[1], set[0], 5);
    await q("delete from guild_memberships where guild_id=$1 and user_id=$2", [c.guild, a.people[1]]);
    await submit(id, a.people[1], set[1], 6);
    assert.equal((await of(a)).solves, 1);
  });

  test("re-importing the same submission does not count it twice", async () => {
    const { id, set, teams: [a], of } = await live("icpc", 1);
    const external = await submit(id, a.captain, set[0], 5, "WRONG_ANSWER");
    await q("update submissions set verdict=verdict where external_submission_id=$1", [external]);
    await submit(id, a.captain, set[0], 9);
    assert.equal((await of(a)).penalty, 29);
  });

  test("one submission scores separately in each bootcamp the member competes in", async () => {
    const [x, y] = [await camp(), await camp()];
    const me = await x.member();
    await q("insert into guild_memberships(guild_id,user_id,joined_at) values($1,$2,now()-interval '9 days')", [y.guild, me]);
    const ids = [await x.round("solo"), await y.round("solo")];
    const [shared] = await problemsOf(ids[0]);
    await q("delete from camp_problems where round_id=$1", [ids[1]]);
    await q("insert into camp_problems values($1,$2,1,'mixed')", [ids[1], shared]);
    for (const id of ids) await startAgo(id, 20);
    await submit(ids[0], me, shared, 5);
    for (const [c, id] of [[x, ids[0]], [y, ids[1]]]) {
      const { scores } = await c.view(me);
      assert.deepEqual(scores.map((s) => [s.round_id, s.solves]), [[id, 1]]);
    }
  });

  test("a scored attempt announces itself to the live board", async () => {
    const { c, id, set, teams: [a] } = await live("icpc", 1);
    const listener = await pool.connect();
    try {
      const heard = [];
      listener.on("notification", (m) => heard.push(JSON.parse(m.payload)));
      await listener.query("listen standings");
      await submit(id, a.captain, set[0], 5);
      await one("select 1");
      for (let i = 0; i < 40 && !heard.some((e) => e.type === "camp" && e.guild_id === c.guild); i++)
        await new Promise((r) => setTimeout(r, 25));
      assert.ok(heard.some((e) => e.type === "camp" && e.guild_id === c.guild));
    } finally {
      await listener.query("unlisten *");
      listener.release(true);
    }
  });
});
