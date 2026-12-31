/* The HTTP layer: who gets in, and what each failure looks like. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { GET, POST } from "../../src/app/api/guild/bootcamp/route.ts";
import { sections } from "../../src/components/bootcamp/Controls.tsx";
import { jar } from "../support/next-stubs.mjs";
import { camp, inHours, pool, problems, q, uniq, user } from "../support/camp.mjs";

after(() => pool.end());
before(() => problems(20, ["api pool"]));
beforeEach(() => jar.clear());

async function signIn(id, expires = "1 hour") {
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+$3::interval)", [token, id, expires]);
  jar.set("cpt_session", token);
}
async function call(guild, { body, query = "", type = "application/json" } = {}) {
  const url = `http://localhost/api/guild/bootcamp?guild=${guild}${query}`;
  const res = body === undefined
    ? await GET(new Request(url))
    : await POST(new Request(url, { method: "POST", body, headers: { "Content-Type": type } }));
  return { status: res.status, json: await res.json() };
}

describe("bootcamp API", () => {
  test("needs a current session", async () => {
    const c = await camp();
    assert.equal((await call(c.guild)).status, 401);
    await signIn(c.leader, "-1 second");
    assert.equal((await call(c.guild)).status, 401);
  });

  test("hides bootcamps from non-members, and clubs and bad ids look the same", async () => {
    const [c, club] = [await camp(), await camp("club")];
    await signIn(await user());
    assert.equal((await call(c.guild)).status, 404);
    assert.equal((await call(c.guild, { body: '{"action":"create","name":"Alpha"}' })).status, 404);
    await signIn(club.leader);
    for (const id of [club.guild, "", "abc", "-1", "1.5"]) assert.equal((await call(id)).status, 404, String(id));
  });

  test("runs commands as the signed-in member, whatever the body claims", async () => {
    const c = await camp();
    const me = await c.member();
    await signIn(me);
    const res = await call(c.guild, {
      body: JSON.stringify({ action: "schedule", user: c.leader, mode: "solo", name: "Mine", start: inHours(1), count: 8 }),
    });
    assert.equal(res.status, 409);
    assert.match(res.json.error, /organizers/);
  });

  test("returns the new round's id, and rule violations as 409 with a message", async () => {
    const c = await camp();
    await signIn(c.leader);
    const schedule = { action: "schedule", mode: "solo", name: "Friday", start: inHours(1), count: 8 };
    const ok = await call(c.guild, { body: JSON.stringify(schedule) });
    assert.equal(ok.status, 200);
    assert.equal((await call(c.guild)).json.rounds[0].id, ok.json.selected);
    const bad = await call(c.guild, { body: JSON.stringify({ ...schedule, count: 3 }) });
    assert.deepEqual([bad.status, bad.json.error], [409, "Choose 7–10 problems."]);
  });

  test("rejects malformed bodies without a server error", async () => {
    const c = await camp();
    await signIn(c.leader);
    assert.equal((await call(c.guild, { body: "{oops" })).status, 400);
    assert.equal((await call(c.guild, { body: '{"action":"leave"}', type: "text/plain" })).status, 400);
    for (const body of ["[]", '"leave"', "7", "{}"]) assert.equal((await call(c.guild, { body })).status, 409, body);
    const nul = JSON.stringify({ action: "create", name: "bad\u0000name" });
    assert.equal((await call(c.guild, { body: nul })).status, 409);
  });

  test("archive sets are for organizers", async () => {
    const c = await camp();
    await signIn(await c.member());
    assert.equal((await call(c.guild, { query: "&sets=1" })).status, 403);
    await signIn(c.leader);
    assert.equal((await call(c.guild, { query: "&sets=1" })).status, 200);
  });

  test("archive sets come by level, then regionals by region with each series together", async () => {
    // Only confirmed names are offered, so these borrow real ones.
    const sets = [
      ["ICPC World Finals 2020", "world-finals", "Global", "World Finals", 2020],
      ["2026 ICPC North America Championship", "championship", "North America", "NAC", 2026],
      ["Northwestern Europe Regional Contest (NWERC) 2024", "regional", "Europe", "NWERC", 2024],
      ["Northwestern Europe Contest (NWERC) 2008", "regional", "Europe", "NWERC", 2008],
      ["ICPC/SWERC 2025", "regional", "Europe", "SWERC", 2025],
      ["The 2019 ICPC Asia Danang Regional Contest", "regional", "Asia", "Vietnam", 2019],
      ["Rocky Mountain Regional Programming Contest 2024", "regional", "North America", "Rocky Mountain", 2024],
      ["2025 ICPC North America Qualifier", "qualifier", "North America", "NAQ", 2025],
    ];
    const names = sets.map(([name]) => name);
    const clear = () => q("delete from contest_sets where slug=any($1)", [names]);
    await clear();
    for (const set of sets.toReversed())
      await q("insert into contest_sets(slug,name,level,region,series,year,url) values($1,$1,$2,$3,$4,$5,'https://x.test')", set);
    const c = await camp();
    await signIn(c.leader);
    const { json } = await call(c.guild, { query: "&sets=1" });
    await clear();
    const mine = json.filter((s) => names.includes(s.name));
    assert.deepEqual(mine.map((s) => s.name), names);
    assert.deepEqual(sections(mine).map(([heading, group]) => [heading, group.length]), [
      ["Kattis · World Finals", 1],
      ["Kattis · Championships", 1],
      ["Kattis · Regionals · Europe", 3],
      ["Kattis · Regionals · Asia", 1],
      ["Kattis · Regionals · North America", 1],
      ["Kattis · Qualifiers", 1],
    ]);
  });

  test("a Codeforces contest is offered once all its problems are imported", async () => {
    await q("delete from problem_catalog where source='cf' and contest_id=1949");
    const add = (letter) =>
      q("insert into problem_catalog(external_id,title,url,contest_id) values($1,$1,'https://x.test',1949)", ["1949" + letter]);
    for (const letter of "ABCDEFGHIJ") await add(letter);
    const c = await camp();
    await signIn(c.leader);
    const offered = async () =>
      (await call(c.guild, { query: "&sets=1" })).json.filter((s) => s.name === "EUC 2024");
    assert.deepEqual(await offered(), []);
    await add("K");
    const found = await offered();
    assert.deepEqual(found, [{ id: "cf-1949", source: "cf", name: "EUC 2024" }]);
    assert.deepEqual(sections(found), [], "it goes under Codeforces, not a Kattis heading");
  });

  test("assignments can be left out of the payload", async () => {
    const c = await camp();
    await signIn(c.leader);
    assert.deepEqual((await call(c.guild)).json.assignments, []);
    assert.equal((await call(c.guild, { query: "&assignments=0" })).json.assignments, undefined);
  });
});
