/* One link takes anyone onto a team: new to the app, new to the guild, or already in it. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import TeamLink from "../../src/components/bootcamp/TeamLink.tsx";
import { POST } from "../../src/app/api/guild/route.ts";
import { GET as startGithub } from "../../src/app/api/auth/signin/route.ts";
import { GET as finishGithub } from "../../src/app/api/auth/callback/route.ts";
import { POST as rotate } from "../../src/app/api/guild/invite/route.ts";
import { getTeamLink, teamLinkProblem } from "../../src/lib/team-links.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, join, one, pool, q, uniq, user } from "../support/camp.mjs";

after(() => pool.end());
beforeEach(() => jar.clear());

async function signIn(id) {
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [token, id]);
  jar.set("cpt_session", token);
}
/** What the Join team button sends. */
async function open(id, team) {
  await signIn(id);
  const res = await POST(new Request("http://localhost/api/guild", {
    method: "POST", body: JSON.stringify({ team }), headers: { "Content-Type": "application/json" },
  }));
  return { status: res.status, json: await res.json() };
}
/** The guild role and team name someone has, as [role, team]. */
async function place(guild, id) {
  const row = await one(
    `select m.role,t.name from guild_memberships m left join camp_seats s using(guild_id,user_id)
     left join camp_teams t on t.id=s.team_id where m.guild_id=$1 and m.user_id=$2`, [guild, id]);
  return row && [row.role, row.name];
}
const link = async (c, who, fields) => {
  await c.act(who, "link", fields);
  return (await c.view(who)).link.code;
};
const problem = async (code, id) => teamLinkProblem(await getTeamLink(code, id));

/** A camp with a team of `size`, and its link. */
async function linked(size = 1) {
  const c = await camp();
  const people = [];
  for (let i = 0; i < size; i++) people.push(await c.member());
  await c.act(people[0], "create", { name: "Alpha" });
  for (const p of people.slice(1)) await c.act(p, "accept", { id: await c.invite(people[0], p) });
  return { c, people, code: await link(c, people[0]) };
}

describe("who a team link takes in", () => {
  test("someone new to the app: asked for a handle, then joins the guild and the team", async () => {
    const { c, code } = await linked();
    const id = await user({ handle: null });
    const refused = await open(id, code);
    assert.deepEqual([refused.status, refused.json.unlinked], [409, true]);
    assert.equal(await place(c.guild, id), null, "refused without joining the guild");
    await q("update users set cf_handle=$2 where id=$1", [id, uniq("new_")]);
    assert.equal((await open(id, code)).status, 200);
    assert.deepEqual(await place(c.guild, id), ["member", "Alpha"]);
    assert.equal(Number(jar.get("cp_active_guild")), c.guild, "and that guild is the one that opens");
  });

  test("someone registered but not in the guild: joins both at once", async () => {
    const { c, code } = await linked();
    const id = await user();
    assert.equal((await open(id, code)).status, 200);
    assert.deepEqual(await place(c.guild, id), ["member", "Alpha"]);
  });

  test("someone in the guild without a team: joins the team and keeps their role", async () => {
    const { c, code } = await linked();
    const officer = await c.member({}, "officer");
    assert.equal((await open(officer, code)).status, 200);
    assert.deepEqual(await place(c.guild, officer), ["officer", "Alpha"]);
  });

  test("someone already on the team: just opens it", async () => {
    const { c, people, code } = await linked();
    assert.equal(await problem(code, people[0]), null);
    assert.equal((await open(people[0], code)).status, 200);
    assert.deepEqual(await place(c.guild, people[0]), ["member", "Alpha"]);
  });

  test("joining clears the invitations they were holding", async () => {
    const { c, code } = await linked();
    const [other, friend] = [await c.member(), await c.member()];
    await c.act(other, "create", { name: "Beta" });
    await c.invite(other, friend);
    await open(friend, code);
    assert.deepEqual((await c.view(friend)).invitations, []);
  });

  test("nobody without signing in", async () => {
    const { code } = await linked();
    const res = await POST(new Request("http://localhost/api/guild", { method: "POST", body: JSON.stringify({ team: code }) }));
    assert.equal(res.status, 401);
  });
});

describe("stopping halfway and opening the link again", () => {
  const path = (code) => `/guild/team/${code}`;
  const start = (code) =>
    startGithub(new Request("http://localhost/api/auth/signin?next=" + encodeURIComponent(path(code))));
  /** GitHub sends them back. Returns where they land. */
  async function finish(github) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) =>
      Response.json(String(url).includes("access_token") ? { access_token: "t" } : github);
    try {
      const state = jar.get("cpt_oauth_state");
      const res = await finishGithub(new Request(`http://localhost/api/auth/callback?code=c&state=${state}`));
      return new URL(res.headers.get("Location")).pathname;
    } finally {
      globalThis.fetch = realFetch;
    }
  }
  const env = { ...process.env };
  before(() => Object.assign(process.env, { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" }));
  after(() => {
    for (const k of ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"])
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  });

  test("every step already done stays done, and nothing is joined until the last one", async () => {
    const { c, code } = await linked();
    // A first GitHub sign-in takes over a lone account without GitHub. With two there is none to take.
    await user({ handle: uniq("a_") });
    await user({ handle: uniq("b_") });
    const github = { id: Math.floor(Math.random() * 2 ** 40), login: uniq("gh"), name: "New person", avatar_url: "", email: null };

    // Left for GitHub and never came back, then opened the link again.
    await start(code);
    jar.clear();
    await start(code);
    assert.equal(await finish(github), path(code), "GitHub brings them back to the link");
    const { id } = await one("select id from users where github_id=$1", [github.id]);

    // Signed in and stopped there. The link still asks for the handle, and holds no seat.
    assert.equal(await problem(code, id), null);
    assert.equal((await open(id, code)).json.unlinked, true);
    assert.equal(await place(c.guild, id), null);

    // Signed out meanwhile: signing in again finds the same account.
    jar.clear();
    await start(code);
    assert.equal(await finish(github), path(code));
    assert.equal((await one("select count(*) n from users where github_id=$1", [github.id])).n, 1);

    // Linked a handle and stopped again.
    await q("update users set cf_handle=$2 where id=$1", [id, uniq("new_")]);
    assert.equal(await place(c.guild, id), null);
    assert.equal((await open(id, code)).status, 200);
    assert.deepEqual(await place(c.guild, id), ["member", "Alpha"]);
  });

  test("the team filled up while they were away: told why, and left out of the guild", async () => {
    const { c, code } = await linked(2);
    const slow = await user({ handle: null });
    assert.equal(await problem(code, slow), null);
    await open(await user(), code);
    await q("update users set cf_handle=$2 where id=$1", [slow, uniq("new_")]);
    assert.match((await open(slow, code)).json.error, /Alpha is full/);
    assert.equal(await place(c.guild, slow), null);
  });

  test("joined the guild on their own in between: the link still adds them to the team", async () => {
    const { c, code } = await linked();
    const id = await user();
    await join(c.guild, id);
    assert.equal((await open(id, code)).status, 200);
    assert.deepEqual(await place(c.guild, id), ["member", "Alpha"]);
  });
});

describe("when a team link refuses", () => {
  /** The page and the button give the same reason, and nothing is written. */
  async function refuses(c, code, id, reason, before = null) {
    assert.match(await problem(code, id), reason);
    const { status, json } = await open(id, code);
    assert.equal(status, 409);
    assert.match(json.error, reason);
    assert.deepEqual(await place(c.guild, id), before);
  }

  test("a full team", async () => {
    const { c, code } = await linked(2);
    await open(await user(), code);
    await refuses(c, code, await user(), /Alpha is full/);
  });

  test("a link stays ended when a seat opens again, and the team can make a new one", async () => {
    const { c, people, code } = await linked(2);
    await open(await user(), code);
    await c.act(people[1], "leave");
    await refuses(c, code, await user(), /has ended/);
    assert.equal((await c.view(people[0])).link, null);
    const next = await link(c, people[0]);
    assert.notEqual(next, code);
    assert.equal((await open(await user(), next)).status, 200);
  });

  test("filling the last seat by invitation ends the link too", async () => {
    const { c, people, code } = await linked(2);
    const friend = await c.member();
    await c.act(friend, "accept", { id: await c.invite(people[0], friend) });
    await c.act(friend, "leave");
    await refuses(c, code, await user(), /has ended/);
  });

  test("an expired link, a replaced one and one that never existed", async () => {
    const { c, people, code } = await linked();
    await q("update camp_team_links set expires=now()-interval '1 second' where code=$1", [code]);
    await refuses(c, code, await user(), /has ended/);
    const second = await link(c, people[0]);
    const third = await link(c, people[0], { replace: true });
    for (const dead of [code, second, "nosuchlink"]) await refuses(c, dead, await user(), /doesn’t work/);
    assert.equal((await open(await user(), third)).status, 200);
  });

  test("a team that is gone", async () => {
    const { c, people, code } = await linked();
    await c.act(people[0], "leave");
    await refuses(c, code, await user(), /doesn’t work/);
  });

  test("someone on another team in this guild, but not in another guild", async () => {
    const { c, code } = await linked();
    const busy = await c.member();
    await c.act(busy, "create", { name: "Beta" });
    await refuses(c, code, busy, /already on Beta/, ["member", "Beta"]);
    const elsewhere = await camp();
    const { people } = await elsewhere.team();
    assert.equal((await open(people[0], code)).status, 200);
  });

  test("seats held by pending invitations, except for the person invited", async () => {
    const { c, people } = await linked();
    const code = (await c.view(people[0])).link.code;
    const [a, b] = [await c.member(), await c.member()];
    await c.invite(people[0], a);
    await c.invite(people[0], b);
    await refuses(c, code, await user(), /held for people already invited/);
    assert.equal((await open(a, code)).status, 200);
  });

  test("two people racing for the last seat: exactly one joins, and the other stays out of the guild", async () => {
    const { c, code } = await linked(2);
    const rivals = [await user(), await user()];
    const { joinTeam } = await import("../../src/lib/team-links.ts");
    const results = await Promise.all(rivals.map((id) => joinTeam(id, code)));
    assert.equal(results.filter((r) => "guild" in r).length, 1);
    const loser = rivals[results.findIndex((r) => "error" in r)];
    assert.equal(await place(c.guild, loser), null);
    const { n } = await one("select count(*) n from camp_seats where guild_id=$1", [c.guild]);
    assert.equal(n, 3);
  });
});

describe("sharing a team link", () => {
  test("anyone on the team can, and they share one link", async () => {
    const { c, people, code } = await linked(2);
    assert.equal(await link(c, people[1]), code);
  });

  test("only the team sees it", async () => {
    const { c } = await linked();
    assert.equal((await c.view(c.leader)).link, null);
    assert.equal((await c.view(await c.member())).link, null);
  });

  test("needs a team with an open seat", async () => {
    const c = await camp();
    await assert.rejects(c.act(await c.member(), "link"), /Join or create a team/);
    const { captain } = await c.team();
    await assert.rejects(c.act(captain, "link"), /no open seats/);
  });

  test("lasts seven days", async () => {
    const { c, people } = await linked();
    const days = (new Date((await c.view(people[0])).link.expires) - Date.now()) / 86400_000;
    assert.ok(days > 6.9 && days <= 7, String(days));
  });
});

describe("the invite dialog", () => {
  test("first draws the same in the browser as on the server, with or without a link", () => {
    for (const link of [null, { code: "abc", expires: new Date().toISOString() }]) {
      const draw = () => renderToString(createElement(TeamLink, { team: "Alpha", link, run: async () => true }));
      const server = draw();
      globalThis.window = { location: { origin: "http://localhost" } };
      try {
        assert.equal(draw(), server);
      } finally {
        delete globalThis.window;
      }
    }
  });
});

describe("the guild code", () => {
  test("can only be replaced by leaders and officers", async () => {
    const c = await camp();
    const id = await c.member();
    const ask = async (who) => {
      await signIn(who);
      return (await rotate(new Request(`http://localhost/api/guild/invite?guild=${c.guild}`, { method: "POST" }))).status;
    };
    assert.equal(await ask(id), 403);
    assert.equal(await ask(c.leader), 200);
    assert.equal(await ask(await join(c.guild, await user(), "officer")), 200);
  });
});
