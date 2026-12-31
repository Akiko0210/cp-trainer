/* Signing in with Google or GitHub, and connecting them to an account you already have. */
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import * as github from "../../src/app/api/auth/signin/route.ts";
import * as githubCallback from "../../src/app/api/auth/callback/route.ts";
import * as google from "../../src/app/api/auth/google/route.ts";
import * as googleCallback from "../../src/app/api/auth/google/callback/route.ts";
import { getSessionUser, upsertGithubUser } from "../../src/lib/auth.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, join, one, pool, q, uniq } from "../support/camp.mjs";

const ORIGIN = "http://localhost:3000";
const ROUTES = { github: ["signin", github, "callback", githubCallback], google: ["google", google, "google/callback", googleCallback] };
let profile, tokenAnswer, sent;
after(() => pool.end());
afterEach(() => mock.restoreAll());
beforeEach(() => {
  jar.clear();
  Object.assign(process.env, {
    NODE_ENV: "production",
    GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret",
    GOOGLE_CLIENT_ID: "g-id", GOOGLE_CLIENT_SECRET: "g-secret",
  });
  delete process.env.PUBLIC_ORIGIN;
  tokenAnswer = { access_token: "token" };
  sent = [];
  mock.method(console, "error", () => {});
  mock.method(globalThis, "fetch", async (url, init) => {
    sent.push([String(url), init]);
    return Response.json(/token/.test(String(url)) ? tokenAnswer : profile);
  });
});

const person = (more = {}) => ({ sub: uniq("sub"), name: "Ana Lee", picture: "https://pic.test/a", email: "ana@example.test", ...more });
const hubber = () => ({ id: Math.floor(Math.random() * 1e12), login: uniq("gh_"), name: "Gi Hub", avatar_url: "https://pic.test/g", email: null });

async function start(provider, { next = "", connect = false, origin = ORIGIN } = {}) {
  const [path, route] = ROUTES[provider];
  const url = `${ORIGIN}/api/auth/${path}${next && `?next=${encodeURIComponent(next)}`}`;
  return connect
    ? route.POST(new Request(url, { method: "POST", headers: origin ? { Origin: origin } : {} }))
    : route.GET(new Request(url));
}
/** What the visitor does at the provider, then the way back. Returns where they land. */
async function comeBack(provider, started, answer = { code: "abc" }) {
  const state = new URL(started.headers.get("Location")).searchParams.get("state");
  const [, , path, route] = ROUTES[provider];
  const res = await route.GET(new Request(`${ORIGIN}/api/auth/${path}?${new URLSearchParams({ state, ...answer })}`));
  return res.headers.get("Location").replace(ORIGIN, "");
}
const signIn = async (provider, options) => comeBack(provider, await start(provider, options));
const connect = (provider) => signIn(provider, { connect: true });
const me = async () => (await getSessionUser())?.id ?? null;

test("a new Google user lands on the invite they came for and can join the guild", async () => {
  profile = person();
  const started = await start("google", { next: "/guild/join/ABC" });
  const to = new URL(started.headers.get("Location"));
  assert.equal(to.origin, "https://accounts.google.com");
  assert.equal(to.searchParams.get("redirect_uri"), `${ORIGIN}/api/auth/google/callback`);
  assert.ok(!to.href.includes("g-secret"));
  assert.equal(await comeBack("google", started), "/guild/join/ABC");
  assert.equal(new URLSearchParams(sent[0][1].body).get("redirect_uri"), `${ORIGIN}/api/auth/google/callback`);

  const user = await getSessionUser();
  assert.equal(user.display_name, "Ana Lee");
  assert.equal(user.github_login, null);
  const { guild, view } = await camp();
  await join(guild, user.id);
  assert.ok((await view(user.id)).members.some((m) => m.id === user.id));
});

test("coming back opens the same account, even with a new email, and keeps a chosen name", async () => {
  profile = person();
  await signIn("google");
  const id = await me();
  await q("update users set display_name='Chosen' where id=$1", [id]);
  jar.clear();
  profile = { ...profile, email: "moved@example.test", name: "Ana Married" };
  await signIn("google");
  assert.equal(await me(), id);
  assert.equal((await getSessionUser()).display_name, "Chosen");
});

test("a matching email never opens someone else's account", async () => {
  profile = person();
  await signIn("google");
  const first = await me();
  jar.clear();
  profile = person();
  await signIn("google");
  assert.notEqual(await me(), first);
  jar.clear();
  profile = { ...hubber(), email: "ana@example.test" };
  await signIn("github");
  assert.notEqual(await me(), first);
});

test("a name Google sends is made safe to show", async () => {
  for (const [name, shown] of [["x".repeat(60), "x".repeat(40)], [undefined, "New member"], ["a\u202eb", "New member"]]) {
    jar.clear();
    profile = person({ name });
    await signIn("google");
    assert.equal((await getSessionUser()).display_name, shown);
  }
});

test("GitHub still works as before and returns to the same account", async () => {
  profile = hubber();
  assert.equal(await signIn("github", { next: "/guild" }), "/guild");
  const id = await me();
  jar.clear();
  assert.equal(await signIn("github"), "/");
  assert.equal(await me(), id);
  assert.equal((await getSessionUser()).github_login, profile.login);
});

test("a GitHub member can connect Google, keep everything, and use either", async () => {
  const gh = (profile = hubber());
  await signIn("github");
  const id = await me();
  const g = (profile = person());
  assert.equal(await connect("google"), "/settings");
  assert.equal(await me(), id);
  jar.clear();
  await signIn("google");
  assert.equal(await me(), id);
  const row = await one("select display_name, avatar_url, github_login from users where id=$1", [id]);
  assert.deepEqual(row, { display_name: "Gi Hub", avatar_url: gh.avatar_url, github_login: gh.login });
  assert.equal(profile, g);
});

test("a Google member can connect GitHub", async () => {
  profile = person();
  await signIn("google");
  const id = await me();
  profile = hubber();
  assert.equal(await connect("github"), "/settings");
  jar.clear();
  await signIn("github");
  assert.equal(await me(), id);
});

test("an identity in use, or a second one of a kind, isn't connected", async () => {
  const taken = (profile = person());
  await signIn("google");
  const other = await me();
  jar.clear();
  profile = hubber();
  await signIn("github");
  const id = await me();
  profile = taken;
  assert.equal(await connect("google"), "/settings?error=taken");
  assert.equal(await me(), id);
  assert.equal((await one("select id from users where google_id=$1", [taken.sub])).id, other);
  profile = person();
  assert.equal(await connect("google"), "/settings");
  profile = person();
  assert.equal(await connect("google"), "/settings?error=other");
});

test("connecting needs this site's own form and the same person at both ends", async () => {
  assert.match((await start("google", { connect: true })).headers.get("Location"), /\/signin\?next=\/settings$/);
  profile = hubber();
  await signIn("github");
  const id = await me();
  for (const origin of ["https://evil.example", null])
    assert.equal((await start("google", { connect: true, origin })).status, 403);

  const started = await start("google", { connect: true });
  const { state } = JSON.parse(jar.get("cpt_oauth"));
  jar.delete("cpt_session");
  profile = hubber();
  const flow = jar.get("cpt_oauth");
  await signIn("github");
  jar.set("cpt_oauth", flow);
  profile = person();
  assert.ok(state);
  assert.equal(await comeBack("google", started), "/signin?error=state");
  assert.equal((await one("select google_id from users where id=$1", [id])).google_id, null);
});

test("cancelled, rejected and forged sign-ins are refused", async () => {
  profile = person();
  assert.equal(await comeBack("google", await start("google", { next: "/guild" }), { error: "access_denied" }),
    "/signin?error=cancelled&next=%2Fguild");
  tokenAnswer = { error: "invalid_grant" };
  assert.equal(await signIn("google"), "/signin?error=failed");
  tokenAnswer = { access_token: "token" };
  profile = { name: "No id" };
  assert.equal(await signIn("google"), "/signin?error=failed");

  profile = person();
  const started = await start("google");
  assert.equal(await comeBack("google", started, { code: "abc", state: "forged" }), "/signin?error=state");
  // One attempt per start: the cookie is gone now.
  assert.equal(await comeBack("google", started), "/signin?error=state");
  // Nor can one provider's answer finish the other's sign-in.
  assert.equal(await comeBack("github", await start("google")), "/signin?error=state");
  jar.set("cpt_oauth", "not json");
  assert.equal(await comeBack("google", started), "/signin?error=state");
  assert.equal(await me(), null);
});

test("a provider without settings can't be started", async () => {
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.equal((await start("google")).headers.get("Location"), `${ORIGIN}/signin?error=unconfigured`);
});

test("GitHub doesn't take over a lone Google account", async () => {
  await q("update users set github_id = -id where github_id is null");
  profile = person();
  await signIn("google");
  const id = await me();
  await q("update users set cf_handle=$2 where id=$1", [id, uniq("cf_")]);
  assert.notEqual(await upsertGithubUser(hubber()), id);
});
