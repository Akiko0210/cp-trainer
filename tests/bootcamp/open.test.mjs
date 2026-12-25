/* Marathons and 5-hour rounds: nobody registers, and a first submission enters you. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { camp, one, pool, problems, problemsOf, q, scoresOf, startAgo, submit, uniq } from "../support/camp.mjs";
import { entryFor } from "../../src/components/bootcamp/entry.ts";

after(() => pool.end());
before(() => problems(60, ["open pool"]));

async function live(mode = "icpc", ago = 150) {
  const c = await camp();
  const fields = {};
  if (mode === "marathon") {
    fields.topics = [uniq("a"), uniq("b"), uniq("c")];
    for (const t of fields.topics) await problems(20, [t]);
  }
  const id = await c.round(mode, fields);
  await startAgo(id, ago);
  return { c, id, set: await problemsOf(id) };
}
/** Teams made in a test are seconds old. Say they formed `minute` minutes into the round. */
const formed = (id, team, minute) =>
  q(
    `update camp_seats set joined_at=(select starts+$2*interval '1 minute' from camp_rounds where id=$1)
      where team_id=$3`,
    [id, minute, team.id],
  );
const names = async (id) => (await scoresOf(id)).map((s) => s.name);
const playersOf = async (id) =>
  (await q("select user_id id from camp_players where round_id=$1 order by 1", [id])).map((r) => r.id);
const status = async (c, id, who) => entryFor(...(await (async () => {
  const data = await c.view(who, id);
  return [data, data.rounds.find((r) => r.id === id), who];
})()));

describe("joining halfway", () => {
  for (const mode of ["icpc", "marathon"])
    test(`${mode}: a team is listed from its first submission`, async () => {
      const { c, id, set } = await live(mode);
      const [a, b] = [await c.team("Early"), await c.team("Late")];
      for (const t of [a, b]) await formed(id, t, -60);
      assert.deepEqual(await names(id), []);
      await submit(id, a.people[1], set[0], 10);
      assert.deepEqual(await names(id), ["Early"]);
      assert.deepEqual(await playersOf(id), [...a.people].sort((x, y) => x - y));
      await submit(id, b.captain, set[0], 140, "WRONG_ANSWER");
      assert.deepEqual(await names(id), ["Early", "Late"], "a rejected try is a submission too");
    });

  test("the clock is the round's, not the team's", async () => {
    const { c, id, set } = await live();
    const team = await c.team();
    await formed(id, team, 100);
    await submit(id, team.captain, set[0], 120);
    assert.equal((await scoresOf(id))[0].penalty, 120);
  });

  test("a team formed during the round counts from when it was full", async () => {
    const { c, id, set } = await live();
    const team = await c.team();
    await formed(id, team, 100);
    await submit(id, team.captain, set[0], 90);
    assert.deepEqual(await names(id), [], "sent before the team was full");
    assert.deepEqual(await playersOf(id), [], "and it does not fix the lineup");
    await submit(id, team.captain, set[1], 100);
    await submit(id, team.people[1], set[2], 99);
    const [score] = await scoresOf(id);
    assert.deepEqual([score.name, score.solves], [team.name, 1]);
  });

  test("an earlier teammate's submission still counts when it arrives later", async () => {
    const { c, id, set } = await live();
    const team = await c.team();
    await formed(id, team, 0);
    await submit(id, team.captain, set[0], 60);
    await submit(id, team.people[2], set[1], 20);
    assert.equal((await scoresOf(id))[0].solves, 2);
  });

  test("two members do not make a team", async () => {
    const { c, id, set } = await live();
    const me = await c.member();
    await c.act(me, "create", { name: "Pair" });
    await q("update camp_seats set joined_at=now()-interval '1 day' where user_id=$1", [me]);
    await submit(id, me, set[0], 10);
    assert.deepEqual([await names(id), await playersOf(id)], [[], []]);
  });

  test("in an individual round anyone enters, alone", async () => {
    const { c, id, set } = await live("solo");
    const team = await c.team();
    const sam = await c.member({ name: "Solo Sam" });
    await submit(id, team.captain, set[0], 10);
    await submit(id, sam, set[0], 11);
    await submit(id, sam, set[1], 12);
    const rows = await scoresOf(id);
    assert.deepEqual(rows.map((r) => r.team), [null, null]);
    assert.equal(rows[0].name, "Solo Sam");
    assert.deepEqual(await playersOf(id), [team.captain, sam].sort((x, y) => x - y));
  });

  test("someone who joins the guild during the round starts from then", async () => {
    const { c, id, set } = await live("solo");
    const me = await c.member();
    await q("update guild_memberships set joined_at=now()-interval '30 minutes' where user_id=$1", [me]);
    await submit(id, me, set[0], 100);
    assert.deepEqual(await names(id), []);
    assert.deepEqual(await playersOf(id), []);
    await submit(id, me, set[1], 130);
    assert.equal((await scoresOf(id))[0].solves, 1);
  });

  test("submissions before the start or after the end enter nobody", async () => {
    const { c, id, set } = await live("solo", 310);
    const me = await c.member();
    await submit(id, me, set[0], -1);
    await submit(id, me, set[1], 300);
    assert.deepEqual([await names(id), await playersOf(id)], [[], []]);
    await submit(id, me, set[2], 299);
    assert.equal((await scoresOf(id))[0].solves, 1, "a late mirror of a submission sent in time");
  });

  test("sprints still need registration", async () => {
    const { c, id, set } = await live("sprint", 30);
    const team = await c.team();
    await formed(id, team, -60);
    await submit(id, team.captain, set[0], 10);
    assert.deepEqual(await names(id), []);
  });

  test("three teammates submitting at once enter one team", async () => {
    const { c, id, set } = await live();
    const team = await c.team();
    await formed(id, team, 0);
    await Promise.all(team.people.map((who, i) => submit(id, who, set[i], 10 + i)));
    const rows = await scoresOf(id);
    assert.deepEqual(rows.map((r) => r.solves), [3]);
    assert.equal((await playersOf(id)).length, 3);
  });

  test("a first import of a whole page enters the round", async () => {
    const { c, id, set } = await live("solo");
    const me = await c.member();
    await q(
      `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
       select $1,p,starts+interval '5 minutes','OK','cf_api',$3+n from camp_rounds,
         unnest($2::bigint[]) with ordinality t(p,n) where id=$4`,
      [me, set, Date.now() * 1000, id],
    );
    assert.equal((await scoresOf(id))[0].solves, set.length);
  });
});

describe("the lineup", () => {
  test("is fixed by the first submission", async () => {
    const { c, id, set } = await live();
    const team = await c.team("Fixed");
    await formed(id, team, 0);
    await submit(id, team.captain, set[0], 10);
    const [, , gone] = team.people;
    await c.act(gone, "leave");
    const sub = await c.member();
    await c.act(sub, "accept", { id: await c.invite(team.captain, sub) });
    await formed(id, team, 20);
    await submit(id, sub, set[1], 30);
    await submit(id, gone, set[2], 31);
    assert.deepEqual((await scoresOf(id)).map((r) => [r.name, r.solves]), [["Fixed", 2]], "the member who left still counts");
    assert.match((await status(c, id, sub)).note, /set its lineup/);
  });

  test("someone who already competed stays with their first team", async () => {
    const { c, id, set } = await live();
    const first = await c.team("First");
    await formed(id, first, 0);
    await submit(id, first.captain, set[0], 10);
    const mover = first.people[1];
    await c.act(mover, "leave");
    const second = await c.team("Second", [await c.member(), await c.member(), mover]);
    await formed(id, second, 20);
    await submit(id, second.captain, set[0], 30);
    await submit(id, mover, set[1], 40);
    const solves = Object.fromEntries((await scoresOf(id)).map((r) => [r.name, r.solves]));
    assert.deepEqual(solves, { First: 2, Second: 1 });
  });

  test("a teammate can link Codeforces after the team entered", async () => {
    const { c, id, set } = await live();
    const people = [await c.member(), await c.member({ handle: null }), await c.member()];
    const team = await c.team("Linked later", people);
    await formed(id, team, 0);
    await submit(id, people[0], set[0], 10);
    await q("update users set cf_handle=$2 where id=$1", [people[1], uniq("new_")]);
    await submit(id, people[1], set[1], 20);
    assert.equal((await scoresOf(id))[0].solves, 2);
  });

  test("a registered entry from before this change is hidden until it submits", async () => {
    const { c, id, set } = await live();
    const team = await c.team("Registered");
    const { id: entry } = await one(
      "insert into camp_entries(round_id,team_id,name) values($1,$2,'Registered') returning id",
      [id, team.id],
    );
    await q(
      `insert into camp_players(round_id,entry_id,user_id,handle,name)
       select $1,$2,id,cf_handle,'P' from users where id=any($3::bigint[])`,
      [id, entry, team.people],
    );
    assert.deepEqual(await names(id), []);
    await submit(id, team.captain, set[0], 5);
    assert.deepEqual((await scoresOf(id)).map((r) => [r.name, r.solves]), [["Registered", 1]]);
  });
});

describe("what a member is told", () => {
  test("matches whether their submission would count", async () => {
    const { c, id, set } = await live();
    const loner = await c.member();
    const captain = await c.member();
    await c.act(captain, "create", { name: "Short" });
    const full = await c.team("Ready", [await c.member(), await c.member({ handle: null }), await c.member()]);
    await formed(id, full, 0);
    const told = async (who) => {
      const { playing, note } = await status(c, id, who);
      return [playing, note];
    };
    assert.match((await told(loner))[1], /Join a team of three/);
    assert.match((await told(captain))[1], /Short has 1 of 3/);
    assert.match((await told(full.people[1]))[1], /Link your Codeforces/);
    const ready = await told(full.captain);
    assert.equal(ready[0], true);
    assert.match(ready[1], /Ready can join right now/);
    for (const who of [loner, captain]) {
      assert.equal((await told(who))[0], false);
      await submit(id, who, set[0], 20);
    }
    assert.deepEqual(await names(id), []);
    await submit(id, full.captain, set[0], 20);
    assert.deepEqual(await told(full.captain), [true, undefined]);
    assert.equal((await c.view(full.captain)).scores[0].mine, true);
  });
  test("says nothing once the round is over", async () => {
    const { c, id } = await live("solo", 301);
    assert.deepEqual(await status(c, id, await c.member()), { playing: false });
  });
});
