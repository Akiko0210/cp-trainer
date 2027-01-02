import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { camp, connectKattis, inHours, one, pool, problems, problemsOf, q, rated, startAgo, submit, uniq } from "../support/camp.mjs";

after(() => pool.end());
before(() => problems(60, ["rounds pool"]));
const roundRow = (id) => one("select *,extract(epoch from ends-starts)/3600 as hours from camp_rounds where id=$1", [id]);
/** Three topics with their own private problems, so other tests cannot drain them. */
async function lanes(count = 20) {
  const topics = [uniq("a"), uniq("b"), uniq("c")];
  const ids = {};
  for (const t of topics) ids[t] = await problems(count, [t]);
  return { topics, ids };
}

describe("scheduling", () => {
  for (const [mode, hours, count] of [["sprint", 1, 8], ["icpc", 5, 8], ["solo", 5, 8], ["marathon", 168, 60]])
    test(`a ${mode} lasts ${hours} hours with ${count} problems`, async () => {
      const c = await camp();
      const id = await c.round(mode, mode === "marathon" ? { topics: (await lanes()).topics } : {});
      const r = await roundRow(id);
      assert.equal(Number(r.hours), hours);
      assert.equal(r.judge, "cf");
      assert.equal(new Set(await problemsOf(id)).size, count);
    });

  test("rejects bad formats, times, counts and topics", async () => {
    const c = await camp();
    const { topics } = await lanes();
    for (const [mode, fields, message] of [
      ["relay", {}, /competition format/],
      ["solo", { start: inHours(-1) }, /future start/],
      ["solo", { start: "soon" }, /future start/],
      ["solo", { count: 6 }, /7–10/],
      ["solo", { count: 11 }, /7–10/],
      ["solo", { count: 7.5 }, /7–10/],
      ["solo", { name: "x" }, /2–48/],
      ["sprint", { count: 0 }, /1–100/],
      ["sprint", { count: 101 }, /1–100/],
      ["sprint", { count: "" }, /1–100/],
      ["sprint", { minutes: 0 }, /1–1440/],
      ["sprint", { minutes: 1441 }, /1–1440/],
      ["sprint", { minutes: 1.5 }, /1–1440/],
      ...["sprint", "solo", "icpc", "marathon"].flatMap((mode) => [
        [mode, { topics, low: 700, high: 900 }, /800 and 3500/],
        [mode, { topics, low: 900, high: 3600 }, /800 and 3500/],
        [mode, { topics, low: 850, high: 900 }, /steps of 100/],
        [mode, { topics, low: "hard", high: 900 }, /800 and 3500/],
        [mode, { topics, low: 1600, high: 1200 }, /above the highest/],
        [mode, { topics, low: 1600, high: "" }, /both a lowest and a highest/],
        [mode, { topics, high: 1600 }, /both a lowest and a highest/],
      ]),
      ["marathon", { topics: undefined }, /three different/],
      ["marathon", { topics: topics.slice(1) }, /three different/],
      ["marathon", { topics: [topics[0], topics[0], topics[1]] }, /three different/],
      ["marathon", { topics: [topics[0], topics[1], "DROP;"] }, /three different/],
    ])
      await assert.rejects(c.round(mode, fields), message, JSON.stringify([mode, fields]));
    assert.deepEqual((await c.view(c.leader)).rounds, []);
  });

  test("a sprint uses its own number of problems and length", async () => {
    const c = await camp();
    const id = await c.round("sprint", { count: 5, minutes: 90 });
    assert.equal(Number((await roundRow(id)).hours), 1.5);
    assert.equal((await problemsOf(id)).length, 5);
    assert.equal((await problemsOf(await c.round("sprint", { count: 1, minutes: 1440 }))).length, 1);
    assert.equal(Number((await roundRow(await c.round("icpc", { minutes: 20 }))).hours), 5, "sprints only");
  });

  test("only marathons repeat weekly", async () => {
    const c = await camp();
    assert.equal((await roundRow(await c.round("sprint", { repeat: true }))).repeat_weekly, false);
    const { topics } = await lanes();
    assert.equal((await roundRow(await c.round("marathon", { topics, repeat: true }))).repeat_weekly, true);
  });

  test("a marathon draws 20 problems per topic, in topic order, easiest first", async () => {
    const c = await camp();
    const { topics, ids } = await lanes();
    const rows = await q(
      "select problem_id id,topic,pos from camp_problems where round_id=$1 order by pos",
      [await c.round("marathon", { topics })],
    );
    topics.forEach((t, i) => {
      const lane = rows.slice(i * 20, i * 20 + 20);
      assert.ok(lane.every((r) => r.topic === t));
      assert.deepEqual(lane.map((r) => r.id), ids[t]);
    });
  });

  test("a problem with two of the chosen tags is drawn once", async () => {
    const c = await camp();
    const { topics } = await lanes(20);
    await problems(5, [topics[0], topics[1]]);
    const drawn = await problemsOf(await c.round("marathon", { topics }));
    assert.equal(new Set(drawn).size, 60);
  });

  test("skips problems that a member has tried, solved or not, interactive or retired", async () => {
    const c = await camp();
    const { topics, ids } = await lanes(23);
    const [t] = topics;
    const tried = ids[t].slice(0, 3);
    for (const [i, verdict] of ["OK", "WRONG_ANSWER", null].entries())
      await q(
        `insert into submissions(user_id,problem_id,submitted_at,verdict,external_submission_id)
         values($1,$2,now()-interval '1 year',$3,$4)`,
        [await c.member(), tried[i], verdict, Date.now() + i],
      );
    const excluded = [
      ...tried,
      ...(await problems(3, [t, "interactive"], { rating: 800 })),
      ...(await problems(3, [t], { rating: 800, active: false })),
    ];
    const drawn = await problemsOf(await c.round("marathon", { topics }));
    assert.equal(drawn.length, 60);
    for (const id of excluded) assert.ok(!drawn.includes(id));
  });

  test("prefers problems this bootcamp has not used", async () => {
    const c = await camp();
    const { topics } = await lanes(40);
    const first = await problemsOf(await c.round("marathon", { topics }));
    const second = await problemsOf(await c.round("marathon", { topics }));
    assert.equal(new Set([...first, ...second]).size, 120);
  });

  test("too few problems cancels the whole request", async () => {
    const c = await camp();
    const { topics } = await lanes(19);
    await assert.rejects(c.round("marathon", { topics }), new RegExp(`${topics[0].slice(1)} has too few problems that nobody`));
    assert.deepEqual((await c.view(c.leader)).rounds, []);
  });

  test("an archive round uses its Kattis problems in order", async () => {
    const c = await camp();
    const confirmed = "ICPC World Finals 2021";
    await q("delete from contest_sets where slug=$1", [confirmed]);
    const set = await one("insert into contest_sets(slug,name,url) values($1,'Finals','https://x.test') returning id", [confirmed]);
    const ids = [];
    for (let i = 0; i < 9; i++) {
      const slug = uniq("k");
      ids.push((await one(
        "insert into problem_catalog(source,external_id,title,url) values('kattis',$1,$1,$2) returning id",
        [slug, "https://open.kattis.com/problems/" + slug],
      )).id);
      await q("insert into contest_set_problems values($1,$2,$3)", [set.id, ids[i], i]);
    }
    const full = await c.round("icpc", { set: set.id });
    assert.equal((await roundRow(full)).judge, "kattis");
    assert.deepEqual(await problemsOf(full), ids, "ICPC rounds keep the full set");
    assert.deepEqual(await problemsOf(await c.round("sprint", { set: set.id, count: 7 })), ids.slice(0, 7));
    await assert.rejects(c.round("sprint", { set: set.id, count: 10 }), /not have enough/);
    const all = await c.round("sprint", { set: set.id, count: 9, low: 3000 });
    assert.deepEqual(await problemsOf(all), ids, "archive problems have no rating to filter by");
    assert.equal((await roundRow(all)).min_rating, null);
    await assert.rejects(c.round("icpc", { set: 2 ** 40 }), /not have enough/);
    // A set that is not on offer cannot be drawn from, even by its id.
    await q("update contest_sets set slug=$2 where id=$1", [set.id, uniq("s")]);
    await assert.rejects(c.round("icpc", { set: set.id }), /not have enough/);
  });

  test("a Codeforces contest uses its own problems in order", async () => {
    const c = await camp();
    // EUC 2025. No rating, so a random draw in another test can't pick these.
    await q("delete from problem_catalog where source='cf' and contest_id=2068");
    const ids = {};
    for (const letter of "KJIHGFEDCBA")
      ids[letter] = (await one(
        "insert into problem_catalog(external_id,title,url,contest_id) values($1,$1,$2,2068) returning id",
        ["2068" + letter, "https://codeforces.com/contest/2068/problem/" + letter],
      )).id;
    const order = [..."ABCDEFGHIJK"].map((letter) => ids[letter]);
    // Trying a problem before doesn't remove it from a real contest.
    await q("insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id) values($1,$2,now(),'OK','cf_api',$3)", [c.leader, ids.A, Date.now()]);
    const full = await c.round("icpc", { set: "cf-2068", low: 800, high: 1200 });
    const row = await roundRow(full);
    assert.equal(row.judge, "cf");
    assert.equal(row.min_rating, null, "a real contest has no difficulty range");
    assert.deepEqual(await problemsOf(full), order);
    assert.deepEqual(await problemsOf(await c.round("sprint", { set: "cf-2068", count: 4 })), order.slice(0, 4));
    await startAgo(full, 1);
    assert.equal((await c.view(c.leader, full)).problems[1].url, "https://codeforces.com/contest/2068/problem/B");
    await assert.rejects(c.round("sprint", { set: "cf-2068", count: 12 }), /EUC 2025 does not have enough/);
    await assert.rejects(c.round("icpc", { set: "cf-1" }), /Select a valid/, "only listed contests");
  });

  test("problems stay hidden from everyone until the start", async () => {
    const c = await camp();
    const id = await c.round("solo");
    const before = await c.view(c.leader, id);
    assert.deepEqual(before.problems, []);
    assert.equal(before.rounds.find((r) => r.id === id).count, 8);
    await startAgo(id, 1);
    assert.equal((await c.view(c.leader, id)).problems.length, 8);
  });

  test("a round from another bootcamp cannot be opened by id", async () => {
    const [c, other] = [await camp(), await camp()];
    const id = await other.round("solo");
    await startAgo(id, 1);
    const data = await c.view(c.leader, id);
    assert.equal(data.selected, undefined);
    assert.deepEqual([data.problems, data.players, data.runs], [[], [], []]);
  });

  test("5-hour rounds keep ratings back until they end", async () => {
    const c = await camp();
    const ratings = async (id) => (await c.view(c.leader, id)).problems.map((p) => p.rating);
    for (const mode of ["icpc", "solo", "sprint"]) {
      const id = await c.round(mode, { count: 8 });
      await startAgo(id, 1);
      const live = await ratings(id);
      assert.equal(live.length, 8);
      assert.ok(live.every((r) => (mode === "sprint" ? r > 0 : r === null)), mode + " while live");
      await startAgo(id, 301);
      assert.ok((await ratings(id)).every((r) => r > 0), mode + " afterwards");
    }
  });

  test("rescheduling moves a round and keeps its length, problems and entries", async () => {
    const c = await camp();
    const { captain } = await c.team();
    const id = await c.round("sprint", { minutes: 90 });
    await c.act(captain, "register", { id });
    const [before, drawn] = [await roundRow(id), await problemsOf(id)];
    const officer = await c.member({}, "officer");
    for (const [who, hours] of [[c.leader, 72], [officer, 2]]) {
      const start = inHours(hours);
      // The id is what makes the API wake the worker.
      assert.equal((await c.act(who, "reschedule", { id, start })).selected, id);
      const { starts, hours: length, title, mode, repeat_weekly, cancelled } = await roundRow(id);
      assert.equal(starts.toISOString(), start);
      assert.equal(Number(length), 1.5);
      assert.deepEqual({ ...before, title, mode, repeat_weekly, cancelled }, before);
    }
    assert.deepEqual(await problemsOf(id), drawn);
    assert.deepEqual((await c.view(captain, id)).scores.map((s) => s.mine), [true]);
  });

  test("the next weekly repeat follows a rescheduled marathon", async () => {
    const c = await camp();
    const { topics } = await lanes(40);
    const id = await c.round("marathon", { topics, repeat: true });
    await c.act(c.leader, "reschedule", { id, start: inHours(50) });
    await startAgo(id, 1);
    await q("select camp_schedule_next($1)", [c.guild]);
    const next = await one("select starts from camp_rounds where previous=$1", [id]);
    assert.deepEqual(next.starts, (await roundRow(id)).ends);
  });

  test("only organizers can reschedule, to a future time, before the start", async () => {
    const [c, other] = [await camp(), await camp()];
    const id = await c.round("solo");
    const { starts } = await roundRow(id);
    const start = inHours(48);
    await assert.rejects(c.act(await c.member(), "reschedule", { id, start }), /Only organizers/);
    await assert.rejects(other.act(other.leader, "reschedule", { id, start }), /already started or was cancelled/);
    for (const bad of [inHours(-1), "soon", undefined])
      await assert.rejects(c.act(c.leader, "reschedule", { id, start: bad }), /future start/);
    assert.deepEqual((await roundRow(id)).starts, starts);
    await startAgo(id, 1);
    await assert.rejects(c.act(c.leader, "reschedule", { id, start }), /already started/);
    const gone = await c.round("solo");
    await c.act(c.leader, "cancel", { id: gone });
    await assert.rejects(c.act(c.leader, "reschedule", { id: gone, start }), /was cancelled/);
  });

  test("a cancelled round disappears and cannot be entered", async () => {
    const c = await camp();
    const { captain: me } = await c.team();
    const id = await c.round("sprint");
    await c.act(me, "register", { id });
    await c.act(c.leader, "cancel", { id });
    const data = await c.view(me, id);
    assert.deepEqual([data.rounds, data.scores, data.problems], [[], [], []]);
    await assert.rejects(c.act(me, "register", { id }), /closed/);
  });
});

describe("sprint registration", () => {
  test("needs the captain, and takes a team of any size", async () => {
    const c = await camp();
    const id = await c.round("sprint");
    const { captain, people } = await c.team();
    await assert.rejects(c.act(people[1], "register", { id }), /captain registers/);
    await assert.rejects(c.act(await c.member(), "register", { id }), /captain registers/);
    const short = await c.member();
    await c.act(short, "create", { name: "Short" });
    await c.act(short, "register", { id });
    assert.deepEqual((await c.view(short, id)).players.map((p) => p.player), [short]);
    await c.act(captain, "register", { id });
    await assert.rejects(c.act(captain, "register", { id }), /already exists/);
    const { players, scores } = await c.view(captain, id);
    const { id: entry } = scores.find((s) => s.mine);
    assert.deepEqual(players.filter((p) => p.entry === entry).map((p) => p.player).sort(), [...people].sort());
    assert.equal(scores.filter((s) => s.mine).length, 1);
  });

  test("every entrant needs a Codeforces handle, in Kattis rounds too", async () => {
    const c = await camp();
    const people = [await c.member(), await c.member(), await c.member({ handle: null })];
    await c.team("Unlinked", people);
    const id = await c.round("sprint");
    await assert.rejects(c.act(people[0], "register", { id }), /linked Codeforces handle/);
    await q("update camp_rounds set judge='kattis' where id=$1", [id]);
    await assert.rejects(c.act(people[0], "register", { id }), /linked Codeforces handle/);
    await q("update users set cf_handle=$2 where id=$1", [people[2], uniq("new_")]);
    await Promise.all(people.map((p) => connectKattis(p)));
    await c.act(people[0], "register", { id });
  });

  test("a Kattis sprint waits until the whole team has a working key, and says who hasn't", async () => {
    const c = await camp();
    const [cap, bo, cy] = [await c.member(), await c.member({ name: "Bo" }), await c.member({ name: "Cy" })];
    await c.team("Keyless", [cap, bo, cy]);
    const id = await c.round("sprint");
    await q("update camp_rounds set judge='kattis' where id=$1", [id]);
    await connectKattis(cap);
    await assert.rejects(c.act(cap, "register", { id }), /Still to connect: (Bo, Cy|Cy, Bo)\.$/);
    await connectKattis(bo);
    await connectKattis(cy, "Rejected");
    await assert.rejects(c.act(cap, "register", { id }), /Still to connect: Cy\.$/, "Kattis turned this key down");
    assert.equal((await c.view(cap, id)).scores.length, 0);
    await connectKattis(cy);
    await c.act(cap, "register", { id });
    assert.equal((await c.view(cap, id)).players.length, 3);
  });

  test("a Codeforces sprint never asks for Kattis", async () => {
    const c = await camp();
    const { captain, people } = await c.team();
    await c.act(captain, "register", { id: await c.round("sprint") });
    await connectKattis(people[1]);
    await connectKattis(people[2], "Rejected");
    const { members } = await c.view(captain);
    assert.deepEqual(people.map((p) => members.find((m) => m.id === p).kattis), [false, true, false]);
  });

  test("is refused for every other format", async () => {
    const c = await camp();
    const { captain } = await c.team();
    for (const mode of ["icpc", "solo", "marathon"]) {
      const id = await c.round(mode, mode === "marathon" ? { topics: (await lanes()).topics } : {});
      for (const action of ["register", "unregister"])
        await assert.rejects(c.act(captain, action, { id }), /No registration needed/, mode);
    }
  });

  test("closes at the start, for entering and withdrawing", async () => {
    const c = await camp();
    const [me, late] = [(await c.team()).captain, (await c.team()).captain];
    const id = await c.round("sprint");
    await c.act(me, "register", { id });
    await startAgo(id, 0);
    await assert.rejects(c.act(late, "register", { id }), /closed/);
    await assert.rejects(c.act(me, "unregister", { id }), /closed/);
    await assert.rejects(c.act(c.leader, "cancel", { id }), /closed/);
  });

  test("withdrawing removes only your own entry and allows re-entry", async () => {
    const c = await camp();
    const [mine, theirs] = [await c.team(), await c.team()];
    const [me, other] = [mine.captain, theirs.captain];
    const id = await c.round("sprint");
    for (const who of [me, other]) await c.act(who, "register", { id });
    await c.act(me, "unregister", { id });
    assert.deepEqual((await c.view(other, id)).players.map((p) => p.player).sort(), [...theirs.people].sort());
    await c.act(me, "register", { id });
  });

  test("a double click registers a team once", async () => {
    const c = await camp();
    const { captain } = await c.team();
    const id = await c.round("sprint");
    const results = await Promise.allSettled([1, 2, 3].map(() => c.act(captain, "register", { id })));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await c.view(captain, id)).players.length, 3);
  });

  test("names are fixed at registration", async () => {
    const c = await camp();
    const { captain, id: team } = await c.team("Original");
    const id = await c.round("sprint");
    await c.act(captain, "register", { id });
    await q("update camp_teams set name='Renamed' where id=$1", [team]);
    assert.equal((await c.view(captain)).scores[0].name, "Original");
  });
});

describe("assignments", () => {
  test("cover a started round's own problems, due within a week of its end", async () => {
    const c = await camp();
    const id = await c.round("solo");
    const set = await problemsOf(id);
    const assign = (fields) => c.act(c.leader, "assign", { id, name: "Review", due: inHours(48), problems: set.slice(0, 2), ...fields });
    await assert.rejects(assign({}), /this round’s problems/, "not before the start");
    await startAgo(id, 10);
    const [foreign] = await problems(1);
    for (const [fields, message] of [
      [{ due: inHours(-1) }, /future deadline/],
      [{ due: inHours(24 * 9) }, /seven days/],
      [{ problems: [] }, /1–100/],
      [{ problems: [set[0], foreign] }, /this round’s problems/],
    ])
      await assert.rejects(assign(fields), message, JSON.stringify(fields));
    await assign({ problems: [set[0], set[0], set[1]] });
    assert.deepEqual((await c.view(await c.member())).assignments[0].problems, [set[0], set[1]]);
  });
});

describe("a difficulty range", () => {
  const ratingsOf = async (round) => (await q(
    `select rating,topic from camp_problems join problem_catalog p on p.id=problem_id
      where round_id=$1 order by pos`, [round],
  ));
  const every = Array.from({ length: 28 }, (_, i) => 800 + i * 100);
  // These tests share the mixed pool, so give it plenty at every rating.
  before(() => rated(["range pool"], Array(6).fill(every).flat()));

  for (const [low, high, count, wanted] of [
    [800, 1600, 5, [800, 1000, 1200, 1400, 1600]],
    [800, 1600, 4, [800, 1100, 1300, 1600]],
    [800, 1600, 6, [800, 1000, 1100, 1300, 1400, 1600]],
    [800, 1500, 5, [800, 1000, 1200, 1300, 1500]],
    [1200, 1200, 3, [1200, 1200, 1200]],
    [900, 1000, 4, [900, 900, 1000, 1000]],
    [900, 2000, 1, [900]],
  ])
    test(`${count} problems over ${low}–${high} climb ${wanted.join(", ")}`, async () => {
      const c = await camp();
      const id = await c.round("sprint", { count, low: String(low), high: String(high) });
      assert.deepEqual((await ratingsOf(id)).map((r) => r.rating), wanted);
      const shown = (await c.view(c.leader)).rounds.find((r) => r.id === id);
      assert.deepEqual([shown.low, shown.high], [low, high]);
    });

  for (const mode of ["icpc", "solo"])
    test(`${mode} rounds climb too`, async () => {
      const c = await camp();
      assert.deepEqual(
        (await ratingsOf(await c.round(mode, { count: 8, low: 800, high: 1500 }))).map((r) => r.rating),
        [800, 900, 1000, 1100, 1200, 1300, 1400, 1500],
      );
    });

  test("a marathon climbs once in each topic, and next week's does the same", async () => {
    const c = await camp();
    const topics = [uniq("a"), uniq("b"), uniq("c")];
    const nine = every.slice(0, 9);
    for (const t of topics) await rated([t], Array(6).fill(nine).flat());
    const id = await c.round("marathon", { topics, low: 800, high: 1600, repeat: true });
    const climbs = async (round) => {
      const rows = await ratingsOf(round);
      return topics.map((t, i) => {
        const lane = rows.slice(i * 20, i * 20 + 20);
        assert.ok(lane.every((r) => r.topic === t));
        return lane.map((r) => r.rating);
      });
    };
    const [first, ...others] = await climbs(id);
    assert.deepEqual([first[0], first[19], new Set(first).size], [800, 1600, 9]);
    assert.deepEqual(first, [...first].sort((a, b) => a - b));
    for (const r of nine) assert.ok([2, 3].includes(first.filter((x) => x === r).length), String(first));
    for (const lane of others) assert.deepEqual(lane, first);

    await startAgo(id, 60);
    await q("select camp_schedule_next($1)", [c.guild]);
    const next = await one("select id,min_rating,max_rating from camp_rounds where previous=$1", [id]);
    assert.deepEqual([next.min_rating, next.max_rating], [800, 1600]);
    assert.deepEqual(await climbs(next.id), [first, first, first]);
    assert.equal(new Set([...(await problemsOf(id)), ...(await problemsOf(next.id))]).size, 120);
  });

  test("says which topic and difficulty ran out, and creates nothing", async () => {
    const c = await camp();
    const topics = [uniq("a"), uniq("b"), uniq("c")];
    const climb = every.slice(0, 20);
    await rated([topics[0]], climb);
    const [tried] = await rated([topics[1]], climb);
    await rated([topics[2]], climb);
    await submit((await one("select id from camp_rounds order by id limit 1")).id, await c.member(), tried, 0, "WRONG_ANSWER");
    await assert.rejects(
      c.round("marathon", { topics, low: 800, high: 2700 }),
      new RegExp(`${topics[1].slice(1)} has too few problems rated 800 that nobody in the guild has tried`),
    );
    assert.deepEqual((await c.view(c.leader)).rounds, []);
  });

  test("an archive round ignores it", async () => {
    // Covered with a real set above; a half-filled range must not block it either.
    const c = await camp();
    await assert.rejects(c.round("icpc", { set: 2 ** 40, low: 900 }), /not have enough/);
  });
});

describe("the check before a draw", () => {
  const worker = async (reply, run) => {
    const calls = [];
    const [realFetch, env] = [globalThis.fetch, { ...process.env }];
    process.env.WORKER_URL = "http://worker.test";
    process.env.WORKER_TOKEN = "t";
    globalThis.fetch = async (url) => (calls.push(new URL(url).pathname), reply());
    try { await run(calls); } finally {
      globalThis.fetch = realFetch;
      for (const k of ["WORKER_URL", "WORKER_TOKEN"]) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
  };
  const answer = (done) => () => Response.json({ done });

  test("asks the worker about every member, once the request makes sense", async () => {
    const c = await camp();
    const member = await c.member();
    await worker(answer(true), async (calls) => {
      await assert.rejects(c.round("solo", { count: 3 }), /7–10/);
      await assert.rejects(
        c.act(member, "schedule", { mode: "solo", name: "Mine", start: inHours(1), count: 8 }), /organizers/);
      await assert.rejects(c.round("icpc", { set: 2 ** 40 }), /not have enough/);
      assert.deepEqual(calls, [], "not for a bad request, a member, or an archive set");
      await c.round("solo");
      assert.deepEqual(calls, [`/guild/${c.guild}/refresh`]);
    });
  });

  test("creates nothing when the check fails or is unfinished", async () => {
    const c = await camp();
    for (const reply of [answer(false), () => new Response("", { status: 500 }), () => { throw new Error("offline"); }])
      await worker(reply, () => assert.rejects(c.round("solo"), /Try again in a minute/));
    assert.deepEqual((await c.view(c.leader)).rounds, []);
  });
});

describe("weekly marathons", () => {
  const next = (guild) => q("select camp_schedule_next($1)", [guild]);
  const successors = (id) => q("select *,starts from camp_rounds where previous=$1", [id]);
  const weekly = async (count = 40) => {
    const c = await camp();
    return { c, id: await c.round("marathon", { topics: (await lanes(count)).topics, repeat: true }) };
  };

  test("open next week's round once, with fresh problems and the same settings", async () => {
    const { c, id } = await weekly();
    await next(c.guild);
    assert.equal((await successors(id)).length, 0, "not before this week starts");
    await startAgo(id, 60);
    await Promise.all([next(c.guild), next(c.guild), next(c.guild)]);
    const made = await successors(id);
    assert.equal(made.length, 1);
    const old = await roundRow(id);
    assert.equal(+made[0].starts, +old.ends);
    assert.deepEqual([made[0].topics, made[0].title, made[0].repeat_weekly], [old.topics, old.title, true]);
    assert.equal(new Set([...(await problemsOf(id)), ...(await problemsOf(made[0].id))]).size, 120);
  });

  test("after downtime skip to the next future slot on the same weekday", async () => {
    const { c, id } = await weekly();
    await startAgo(id, 60 * 24 * 24); // 24 days: weeks two and three were missed
    await next(c.guild);
    const [made] = await successors(id);
    assert.ok(+made.starts > Date.now());
    assert.ok(+made.starts <= Date.now() + 7 * 86400_000);
    assert.equal((+made.starts - +(await roundRow(id)).starts) % (7 * 86400_000), 0);
  });

  test("cancelling the next round ends the series", async () => {
    const { c, id } = await weekly();
    await startAgo(id, 60);
    await next(c.guild);
    const [made] = await successors(id);
    await c.act(c.leader, "cancel", { id: made.id });
    await next(c.guild);
    assert.equal((await successors(id)).length, 1);
    assert.equal((await successors(made.id)).length, 0);
  });

  test("a failed draw leaves no empty round behind", async () => {
    const { c, id } = await weekly(20);
    await startAgo(id, 60);
    const member = await c.member();
    for (const p of (await problemsOf(id)).slice(0, 1)) await submit(id, member, p, 5);
    await assert.rejects(next(c.guild), /has too few problems/);
    assert.equal((await successors(id)).length, 0);
  });
});
