/* A virtual contest from start to results, against a real database. */
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, beforeEach, describe, test } from "node:test";
import { POST as start } from "../../src/app/api/icpc/sessions/route.ts";
import { GET as read, PATCH as change } from "../../src/app/api/icpc/sessions/[id]/route.ts";
import { POST as mistake } from "../../src/app/api/mistakes/route.ts";
import { getContest, getContestSets, getLadder, getOpenSession, getPastSessions, getSetDetail, getSetFilterOptions } from "../../src/lib/icpc-queries.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, join, one, pool, q, uniq, user } from "../support/camp.mjs";

after(() => pool.end());
beforeEach(() => jar.clear());

async function signIn(id) {
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [token, id]);
  jar.set("cpt_session", token);
}
const send = (handler, body, id) =>
  handler(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(id) }) })
    .then(async (r) => ({ status: r.status, json: await r.json() }));

async function makeSet(size = 3) {
  const slug = uniq("set");
  const set = await one("insert into contest_sets(slug,name,url) values($1,'Regional','https://x.test') returning id", [slug]);
  const problems = [];
  for (let i = 0; i < size; i++) {
    const p = await one(
      "insert into problem_catalog(source,external_id,title,url,active) values('kattis',$1,'P','https://open.kattis.com/problems/x',false) returning id",
      [uniq("k")],
    );
    await q("insert into contest_set_problems values($1,$2,$3)", [set.id, p.id, i]);
    problems.push(p.id);
  }
  return { id: set.id, slug, problems };
}
describe("sets on offer", () => {
  test("are only confirmed contests, but past sessions on the others stay", async () => {
    const who = await user();
    const real = await makeSet();
    const other = await makeSet();
    const name = "ICPC World Finals 2021", series = uniq("series");
    await q("delete from contest_sets where slug=$1", [name]);
    await q("update contest_sets set slug=$2 where id=$1", [real.id, name]);
    await q("update contest_sets set series=$2,level=$2,region='Europe',year=2009 where id=any($1)", [[real.id, other.id], series]);
    await contest(who, other, 400, { ended: 300 });

    assert.deepEqual((await getContestSets(who, { series })).map((s) => s.id), [real.id]);
    const { series: options, levels } = await getSetFilterOptions();
    assert.equal(options.find((s) => s.series === series).n, 1);
    assert.equal(levels.find((l) => l.level === series).n, 1);
    assert.equal((await getLadder(who)).find((l) => l.level === series).sets, 1);

    assert.equal((await getPastSessions(who)).length, 1);
    assert.equal((await getSetDetail(who, other.slug)).problems.length, 3);
  });
});

/** A contest that began `minutes` ago. */
async function contest(who, set, minutes = 0, { duration = 18000, ended = null } = {}) {
  const row = await one(
    `insert into contest_sessions(user_id,set_id,started_at,duration_s,ended_at)
     values($1,$2,now()-$3*interval '1 minute',$4,case when $5::int is null then null
       else now()-$3*interval '1 minute'+$5*interval '1 minute' end) returning id`,
    [who, set.id, minutes, duration, ended],
  );
  return row.id;
}
/** A judged submission, `minute` minutes into the session. */
const submit = (session, problem, verdict, minute, source = "kattis_cli") =>
  q(
    `insert into submissions(user_id,problem_id,verdict,submitted_at,source,external_submission_id)
     select user_id,$2,$3,started_at+$4*interval '1 minute',$5,$6 from contest_sessions where id=$1`,
    [session, problem, verdict, minute, source, randomInt(1, 2 ** 40)],
  );
const mine = (c) => c.board.find((r) => r.me);

describe("the clock", () => {
  test("starting twice, even at once, leaves one contest", async () => {
    const [me, set] = [await user(), await makeSet()];
    await signIn(me);
    const results = await Promise.all([1, 2, 3].map(() => send(start, { setSlug: set.slug })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
    const open = await getOpenSession(me);
    assert.equal(open.duration_s, 18000, "five hours unless asked otherwise");
  });
  test("a contest past its time closes at the bell, not when someone looks", async () => {
    const [me, set] = [await user(), await makeSet()];
    const id = await contest(me, set, 400);
    assert.equal(await getOpenSession(me), null);
    const row = await one("select extract(epoch from ended_at-started_at)::int as s from contest_sessions where id=$1", [id]);
    assert.equal(row.s, 18000);
    assert.equal((await getContest(me, id)).over, true);
    await signIn(me);
    assert.equal((await send(start, { setSlug: set.slug })).status, 200, "and doesn't block the next one");
  });
  test("ending early works once, and elapsed time never passes the duration", async () => {
    const [me, set] = [await user(), await makeSet()];
    const id = await contest(me, set, 30);
    assert.equal(Math.floor((await getContest(me, id)).elapsed_s / 60), 30);
    await signIn(me);
    const done = await send(change, { action: "end" }, id);
    assert.deepEqual([done.status, done.json.over, done.json.elapsed_s], [200, true, 18000]);
    assert.equal((await send(change, { action: "end" }, id)).status, 409);
  });
});

describe("what counts", () => {
  test("only judged submissions to this set, inside the window", async () => {
    const [me, set, other] = [await user(), await makeSet(), await makeSet(1)];
    const [a, b, c] = set.problems;
    const id = await contest(me, set, 200, { duration: 7200 });
    await submit(id, a, "OK", -1);
    await submit(id, b, "WRONG_ANSWER", 10);
    await submit(id, b, "OK", 119);
    await submit(id, c, "OK", 120);
    await submit(id, c, "OK", 50, "manual");
    await submit(id, other.problems[0], "OK", 20);
    const row = mine(await getContest(me, id));
    assert.deepEqual(row.cells, { [b]: { minute: 119, rejected: 1 } });
    assert.deepEqual([row.solved, row.penalty], [1, 139]);
  });
  test("a verdict that lands after the bell still counts", async () => {
    const [me, set] = [await user(), await makeSet()];
    const id = await contest(me, set, 301);
    const job = randomUUID();
    await q(
      `insert into kattis_jobs(id,user_id,version,problem_id,state,created,language)
       values($1,$2,$3,$4,'judging',now()-interval '2 minutes','Java')`,
      [job, me, randomUUID(), set.problems[0]],
    );
    const waiting = await getContest(me, id);
    assert.equal(waiting.over, true);
    assert.deepEqual([waiting.runs[0].state, waiting.runs[0].language, mine(waiting).solved], ["judging", "Java", 0]);
    await submit(id, set.problems[0], "OK", 299);
    await q(`update kattis_jobs set state='done',result='{"code":"OK","verdict":"Accepted"}' where id=$1`, [job]);
    const judged = await getContest(me, id);
    assert.deepEqual([judged.runs[0].verdict, mine(judged).solved], ["OK", 1]);
  });
  test("submissions made after ending early are practice", async () => {
    const [me, set] = [await user(), await makeSet()];
    const id = await contest(me, set, 100, { ended: 60 });
    await submit(id, set.problems[0], "OK", 59);
    await submit(id, set.problems[1], "OK", 61);
    assert.deepEqual(Object.keys(mine(await getContest(me, id)).cells), [String(set.problems[0])]);
  });
});

describe("marking by hand", () => {
  test("solves, once, counts everywhere, and can be undone", async () => {
    const [me, set] = [await user(), await makeSet()];
    const [a] = set.problems;
    const id = await contest(me, set, 45);
    await signIn(me);
    await send(change, { action: "solve", problemId: a }, id);
    const twice = (await send(change, { action: "solve", problemId: a }, id)).json;
    assert.deepEqual([twice.by_hand, mine(twice).solved, mine(twice).penalty], [[a], 1, 45]);
    assert.equal((await getSetDetail(me, set.slug)).problems.find((p) => p.id === a).solved, true);
    const undone = (await send(change, { action: "unsolve", problemId: a }, id)).json;
    assert.deepEqual([undone.by_hand, mine(undone).solved], [[], 0]);
    assert.equal((await getSetDetail(me, set.slug)).problems.find((p) => p.id === a).solved, false);
  });
  test("undo keeps a mark made before the contest", async () => {
    const [me, set] = [await user(), await makeSet()];
    const [a] = set.problems;
    const id = await contest(me, set, 10);
    await q("insert into submissions(user_id,problem_id,verdict,submitted_at,source,external_submission_id) values($1,$2,'OK',now()-interval '1 day','manual',$2)", [me, a]);
    await signIn(me);
    assert.equal(mine((await send(change, { action: "solve", problemId: a }, id)).json).solved, 1, "re-solving counts now");
    await send(change, { action: "unsolve", problemId: a }, id);
    assert.equal((await getSetDetail(me, set.slug)).problems.find((p) => p.id === a).solved, true);
  });
  test("refuses other sets' problems, nonsense and finished contests", async () => {
    const [me, set, other] = [await user(), await makeSet(), await makeSet(1)];
    const id = await contest(me, set, 5);
    await signIn(me);
    for (const problemId of [other.problems[0], "x", null, 1.5])
      assert.equal((await send(change, { action: "solve", problemId }, id)).status, 400, String(problemId));
    assert.equal((await send(change, { action: "dance" }, id)).status, 400);
    await send(change, { action: "end" }, id);
    assert.equal((await send(change, { action: "solve", problemId: set.problems[0] }, id)).status, 409);
  });
});

describe("racing your guild", () => {
  async function race() {
    const [guild, set] = [await camp("club"), await makeSet()];
    const rival = await guild.member({ name: "Rival" });
    const me = await guild.member();
    return { guild, set, rival, me };
  }
  test("a guildmate appears as they stood at the same minute", async () => {
    const { set, rival, me } = await race();
    const [a, b] = set.problems;
    const theirs = await contest(rival, set, 5000, { ended: 300 });
    await submit(theirs, a, "OK", 20);
    await submit(theirs, b, "OK", 90);
    const id = await contest(me, set, 30);
    const row = (await getContest(me, id)).board.find((r) => !r.me);
    assert.deepEqual([row.name, row.solved, Object.keys(row.cells)], ["Rival", 1, [String(a)]]);
    await q("update contest_sessions set started_at=now()-interval '100 minutes' where id=$1", [id]);
    assert.equal((await getContest(me, id)).board.find((r) => !r.me).solved, 2);
  });
  test("their first real run is used: not a false start, not a better second go", async () => {
    const { set, rival, me } = await race();
    await contest(rival, set, 9000, { ended: 1 });
    const first = await contest(rival, set, 8000, { ended: 300 });
    await submit(first, set.problems[0], "WRONG_ANSWER", 5);
    const second = await contest(rival, set, 5000, { ended: 300 });
    await submit(second, set.problems[0], "OK", 1);
    const board = (await getContest(me, await contest(me, set, 200))).board;
    assert.deepEqual(board.filter((r) => !r.me).map((r) => [r.id, r.solved]), [[first, 0]]);
  });
  test("people outside your guilds, and other sets, stay off the board", async () => {
    const { set, rival, me } = await race();
    const [stranger, elsewhere] = [await user(), await makeSet(1)];
    await submit(await contest(stranger, set, 900, { ended: 300 }), set.problems[0], "OK", 5);
    await submit(await contest(rival, elsewhere, 900, { ended: 300 }), elsewhere.problems[0], "OK", 5);
    assert.equal((await getContest(me, await contest(me, set, 200))).board.length, 1);
  });
  test("sharing two guilds doesn't list someone twice", async () => {
    const { set, rival, me } = await race();
    const second = await camp("club");
    await join(second.guild, rival);
    await join(second.guild, me);
    await submit(await contest(rival, set, 900, { ended: 300 }), set.problems[0], "OK", 5);
    assert.equal((await getContest(me, await contest(me, set, 200))).board.length, 2);
  });
});

describe("privacy", () => {
  test("nobody else can read, change or tag your contest", async () => {
    const [me, set] = [await user(), await makeSet()];
    const id = await contest(me, set, 60, { ended: 50 });
    assert.equal((await send(read, {}, id)).status, 401);
    await signIn(await user());
    assert.equal((await send(read, {}, id)).status, 404);
    assert.equal((await send(change, { action: "end" }, id)).status, 409);
    assert.equal((await send(mistake, { sessionId: id, problemId: set.problems[0], tags: ["wrong_algorithm"] })).status, 400);
    for (const bad of ["abc", "1.5", "-1"]) assert.equal((await send(read, {}, bad)).status, 404, bad);
  });
});

describe("afterwards", () => {
  test("a missed problem can be tagged, and the tag is kept", async () => {
    const [me, set] = [await user(), await makeSet()];
    const { MISTAKE_TAGS } = await import("../../src/lib/taxonomy.ts");
    const tag = MISTAKE_TAGS[0].tag;
    const id = await contest(me, set, 60);
    await signIn(me);
    const body = { sessionId: id, problemId: set.problems[1], tags: [tag] };
    assert.equal((await send(mistake, body)).status, 400, "not while it is running");
    await send(change, { action: "end" }, id);
    assert.equal((await send(mistake, body)).status, 200);
    const done = await getContest(me, id);
    assert.deepEqual(done.tags, [{ problem_id: set.problems[1], tag }]);
    assert.equal(mine(done).solved, 0);
  });
  test("history shows solved, penalty and the size of the set", async () => {
    const [me, set] = [await user(), await makeSet(4)];
    const id = await contest(me, set, 900, { ended: 300 });
    await submit(id, set.problems[0], "WRONG_ANSWER", 3);
    await submit(id, set.problems[0], "OK", 9);
    const [past] = await getPastSessions(me);
    assert.deepEqual([past.id, past.solved, past.penalty, past.problems], [id, 1, 29, 4]);
  });
});
