/* Creating and joining any guild needs a Codeforces handle. */
import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";
import { POST } from "../../src/app/api/guild/route.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, join, one, pool, q, uniq, user } from "../support/camp.mjs";

after(() => pool.end());
beforeEach(() => jar.clear());

async function post(id, body) {
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [token, id]);
  jar.set("cpt_session", token);
  const res = await POST(new Request("http://localhost/api/guild", {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  }));
  return { status: res.status, json: await res.json() };
}
const guildsOf = (id) => q("select guild_id from guild_memberships where user_id=$1", [id]);

describe("a Codeforces handle", () => {
  for (const kind of ["club", "icpc_bootcamp"]) {
    test(`is needed to create a ${kind}`, async () => {
      const id = await user({ handle: null });
      const name = uniq("Guild ");
      const refused = await post(id, { name, kind });
      assert.equal(refused.status, 409);
      assert.match(refused.json.error, /Link your Codeforces handle/);
      assert.equal(await one("select id from guilds where name=$1", [name]), null);
      await q("update users set cf_handle=$2 where id=$1", [id, uniq("new_")]);
      assert.equal((await post(id, { name, kind })).status, 200);
    });

    test(`is needed to join a ${kind}, and the same code works after linking`, async () => {
      const { guild } = await camp(kind);
      const { invite_code: code } = await one("select invite_code from guilds where id=$1", [guild]);
      const id = await user({ handle: null });
      const refused = await post(id, { code });
      assert.deepEqual([refused.status, refused.json.unlinked], [409, true]);
      assert.deepEqual(await guildsOf(id), []);
      await q("update users set cf_handle=$2 where id=$1", [id, uniq("new_")]);
      assert.equal((await post(id, { code })).status, 200);
      assert.equal((await guildsOf(id)).length, 1);
    });
  }

  test("is not needed to stay, or to open a guild you are already in", async () => {
    const { guild } = await camp();
    const { invite_code: code } = await one("select invite_code from guilds where id=$1", [guild]);
    const id = await join(guild, await user({ handle: null }));
    assert.equal((await post(id, { code })).status, 200);
    assert.equal((await guildsOf(id)).length, 1);
  });

  test("a wrong code is still just a wrong code", async () => {
    assert.equal((await post(await user({ handle: null }), { code: "NOSUCH99" })).status, 404);
  });
});
