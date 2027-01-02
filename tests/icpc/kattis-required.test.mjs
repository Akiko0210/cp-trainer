/* What needs a Kattis key, on a server whose worker can submit to Kattis. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, beforeEach, describe, test } from "node:test";
import { jar } from "../support/next-stubs.mjs";

/** Stands in for the worker. `judge` is what it says about itself, or null when it breaks. */
let judge = true;
const asked = [];
const worker = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  asked.push({ path: req.url, token: req.headers["x-worker-token"], ...JSON.parse(body) });
  res.writeHead(judge === null ? 500 : 200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(judge === null ? {} : { connected: false, enabled: judge }));
});
await new Promise((done) => worker.listen(0, "127.0.0.1", done));
process.env.WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
process.env.WORKER_TOKEN = "test-token";
// The app reads the worker's address as it loads, so it loads after the lines above.
const { connectKattis, one, pool, q, uniq, user } = await import("../support/camp.mjs");
const { POST: start } = await import("../../src/app/api/icpc/sessions/route.ts");
const { PATCH: change } = await import("../../src/app/api/icpc/sessions/[id]/route.ts");

after(() => {
  worker.close();
  return pool.end();
});
beforeEach(() => {
  jar.clear();
  judge = true;
  asked.length = 0;
});

async function setup() {
  const id = await user();
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [token, id]);
  jar.set("cpt_session", token);
  const slug = uniq("set");
  const set = await one("insert into contest_sets(slug,name,url) values($1,'Regional','https://x.test') returning id", [slug]);
  const problem = await one(
    "insert into problem_catalog(source,external_id,title,url,active) values('kattis',$1,'P','https://open.kattis.com/problems/x',false) returning id",
    [uniq("k")],
  );
  await q("insert into contest_set_problems values($1,$2,0)", [set.id, problem.id]);
  return { id, slug, problem: problem.id };
}
const send = async (handler, body, id) => {
  const res = await handler(
    new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: String(id) }) },
  );
  return { status: res.status, json: await res.json() };
};
const sessions = async (id) =>
  (await q("select id from contest_sessions where user_id=$1", [id])).length;

describe("a virtual contest", () => {
  test("doesn't start without a key, or with one Kattis turned down", async () => {
    const me = await setup();
    // Refusing must not touch the timer they already have running.
    await q("insert into attempts(user_id,problem_id,started_at) values($1,$2,now())", [me.id, me.problem]);
    for (const prepare of [() => {}, () => connectKattis(me.id, "Rejected")]) {
      await prepare();
      const { status, json } = await send(start, { setSlug: me.slug });
      assert.equal(status, 409);
      assert.match(json.error, /Connect your Kattis account/);
    }
    assert.equal(await sessions(me.id), 0);
    assert.equal((await one("select ended_at from attempts where user_id=$1", [me.id])).ended_at, null);
    assert.deepEqual(asked[0], { path: "/kattis", token: "test-token", user: me.id, action: "info" });
  });

  test("starts with a key, even while the worker is down", async () => {
    const me = await setup();
    await connectKattis(me.id);
    judge = null;
    assert.equal((await send(start, { setSlug: me.slug })).status, 200);
  });

  test("a worker that doesn't answer isn't a way around the key", async () => {
    const me = await setup();
    judge = null;
    assert.equal((await send(start, { setSlug: me.slug })).status, 503);
    assert.equal(await sessions(me.id), 0);
  });

  test("solves can be marked by hand only where Kattis judging is off", async () => {
    const me = await setup();
    judge = false;
    const { status, json } = await send(start, { setSlug: me.slug });
    assert.equal(status, 200, "nobody can connect here, so nobody has to");
    const mark = { action: "solve", problemId: me.problem };

    for (const [state, expected] of [[true, 409], [null, 503]]) {
      judge = state;
      assert.equal((await send(change, mark, json.id)).status, expected);
    }
    judge = false;
    assert.deepEqual((await send(change, mark, json.id)).json.by_hand, [me.problem]);
    judge = true;
    assert.deepEqual((await send(change, { ...mark, action: "unsolve" }, json.id)).json.by_hand, []);
  });
});
