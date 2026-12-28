/* Username and password sign-in, on the live site too. */
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { POST, PUT } from "../../src/app/api/auth/password/route.ts";
import { POST as LOCAL } from "../../src/app/api/auth/local/route.ts";
import { PATCH as RENAME } from "../../src/app/api/user/route.ts";
import { getSessionUser, localSignInEnabled, safeNext, upsertGithubUser } from "../../src/lib/auth.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, join, one, pool, q, uniq } from "../support/camp.mjs";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery";
after(() => pool.end());
beforeEach(async () => {
  jar.clear();
  await q("delete from auth_limits");
  Object.assign(process.env, { NODE_ENV: "production", ENABLE_PASSWORD_SIGNIN: "1", ENABLE_LOCAL_SIGNIN: "1" });
  delete process.env.PUBLIC_ORIGIN;
});

async function send(handler, body, { origin = ORIGIN, ip = "192.0.2.1" } = {}) {
  const res = await handler(new Request(`${ORIGIN}/api/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...(origin && { Origin: origin }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: res.status, ...(await res.json()) };
}
const post = (body, options) => send(POST, body, options);
const put = (body, options) => send(PUT, body, options);
const newName = () => uniq("Me_");
async function signUp(username = newName(), password = PASSWORD) {
  jar.clear();
  assert.equal((await post({ username, password, create: true })).status, 200);
  return { username, id: (await getSessionUser()).id };
}

test("a new user can sign up and join a guild, then sign in with the password only", async () => {
  const { username, id } = await signUp();
  assert.equal((await getSessionUser()).display_name, username);
  const { guild, view } = await camp();
  await join(guild, id);
  assert.ok((await view(id)).members.some((m) => m.id === id && m.name === username));
  const { hash } = await one("select hash from password_logins where user_id=$1", [id]);
  assert.ok(!hash.includes(PASSWORD));

  jar.clear();
  assert.equal((await post({ username, password: PASSWORD + "!" })).status, 401);
  assert.equal(jar.size, 0);
  assert.equal((await post({ username: ` ${username.toUpperCase()} `, password: PASSWORD })).status, 200);
  assert.equal((await getSessionUser()).id, id);
});

test("a taken username is refused, whatever its case, and leaves no spare user behind", async () => {
  const { username } = await signUp();
  jar.clear();
  assert.equal((await post({ username: username.toUpperCase(), password: PASSWORD, create: true })).status, 409);
  assert.equal(jar.size, 0);
  assert.equal((await one("select count(*)::int n from users where lower(display_name)=lower($1)", [username])).n, 1);
});

test("a wrong password and an unknown username look the same", async () => {
  const { username } = await signUp();
  const wrong = await post({ username, password: "not the password" });
  assert.deepEqual(wrong, await post({ username: newName(), password: PASSWORD }));
  assert.equal(wrong.status, 401);
});

test("bad input is refused", async () => {
  for (const body of ["", "null", "[]", {}, { username: "ab", password: PASSWORD }, { username: "x".repeat(21), password: PASSWORD },
    { username: "a b c", password: PASSWORD }, { username: "a\0bc", password: PASSWORD }, { username: ["abc"], password: PASSWORD },
    { username: newName(), password: "short" }, { username: newName(), password: "x".repeat(201) }]) {
    const create = typeof body === "string" ? body : { ...body, create: true };
    assert.ok([400, 401].includes((await post(create)).status), JSON.stringify(body));
    assert.equal((await post(body)).status, 401, JSON.stringify(body));
  }
});

test("other sites can't post the form", async () => {
  const { id } = await signUp();
  for (const origin of ["https://evil.example", null]) {
    assert.equal((await post({ username: newName(), password: PASSWORD, create: true }, { origin })).status, 403);
    assert.equal((await put({ current: PASSWORD, password: "another password" }, { origin })).status, 403);
  }
  assert.equal((await getSessionUser()).id, id);
});

test("it is off unless switched on, and the local button never works in production", async () => {
  const { username } = await signUp();
  for (const off of ["0", ""]) {
    process.env.ENABLE_PASSWORD_SIGNIN = off;
    assert.equal((await post({ username, password: PASSWORD })).status, 404);
    assert.equal((await put({ current: PASSWORD, password: "another password" })).status, 404);
  }
  assert.equal(localSignInEnabled(), false);
});

test("guessing is limited per username and address, without locking out the owner elsewhere", async () => {
  const { username } = await signUp();
  for (let i = 0; i < 10; i++) assert.equal((await post({ username, password: "wrong guess" })).status, 401);
  assert.equal((await post({ username, password: PASSWORD })).status, 429);
  assert.equal((await post({ username: newName(), password: PASSWORD })).status, 401);
  assert.equal((await post({ username, password: PASSWORD }, { ip: "192.0.2.2" })).status, 200);

  await q("update auth_limits set resets_at = now() - interval '1 second'");
  assert.equal((await post({ username, password: PASSWORD })).status, 200);
});

test("guessing from many addresses is limited too", async () => {
  const { username } = await signUp();
  for (let i = 0; i < 50; i++)
    assert.equal((await post({ username, password: "wrong guess" }, { ip: `198.51.100.${i}` })).status, 401);
  assert.equal((await post({ username, password: PASSWORD }, { ip: "192.0.2.9" })).status, 429);
});

test("new accounts from one address are limited", async () => {
  const username = (await signUp()).username;
  const statuses = [];
  // Taken names count as well, and cost nothing to try.
  for (let i = 0; i < 40; i++) statuses.push((await post({ username, password: PASSWORD, create: true })).status);
  assert.deepEqual([...new Set(statuses)], [409, 429]);
  assert.equal(statuses.indexOf(429), 39);
});

test("changing the password needs the current one and signs out everything else", async () => {
  const { username, id } = await signUp();
  const elsewhere = jar.get("cpt_session");
  jar.clear();
  await post({ username, password: PASSWORD });
  assert.equal((await put({ current: "not it at all", password: "another password" })).status, 403);
  assert.equal((await put({ password: "another password" })).status, 403);
  assert.equal((await put({ current: PASSWORD, password: "short" })).status, 400);
  assert.equal((await put({ current: PASSWORD, password: "another password" })).status, 200);
  assert.equal((await getSessionUser()).id, id);
  jar.set("cpt_session", elsewhere);
  assert.equal(await getSessionUser(), null);
  assert.equal((await put({ current: PASSWORD, password: PASSWORD })).status, 401);
  assert.equal((await post({ username, password: PASSWORD })).status, 401);
  assert.equal((await post({ username, password: "another password" })).status, 200);
});

test("a GitHub member can add a username and keeps their account", async () => {
  const { username: taken } = await signUp();
  const id = await upsertGithubUser({ id: Date.now(), login: uniq("gh_"), name: "Gi", avatar_url: "", email: null });
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [`t${id}`, id]);
  jar.set("cpt_session", `t${id}`);
  assert.equal((await put({ username: taken, password: PASSWORD })).status, 409);
  const username = newName();
  assert.equal((await put({ username, password: PASSWORD })).status, 200);
  jar.clear();
  assert.equal((await post({ username, password: PASSWORD })).status, 200);
  assert.equal((await getSessionUser()).id, id);
  assert.equal((await getSessionUser()).display_name, "Gi");
});

test("neither the local button nor GitHub takes over a password account", async () => {
  process.env.NODE_ENV = "development";
  // Alone in the database, so that it would be the only candidate for both.
  await q("update users set github_id = -id where github_id is null");
  const { id } = await signUp();
  await q("update users set cf_handle=$2 where id=$1", [id, uniq("cf_")]);
  const github = await upsertGithubUser({ id: Date.now(), login: uniq("gh_"), name: null, avatar_url: "", email: null });
  assert.notEqual(github, id);
  const res = await LOCAL(new Request(`${ORIGIN}/api/auth/local`, { method: "POST", headers: { Origin: ORIGIN } }));
  assert.equal(res.status, 303);
  assert.notEqual((await getSessionUser()).id, id);
});

test("names can be changed, but not to nothing or to something misleading", async () => {
  await signUp();
  assert.deepEqual(await send(RENAME, { display_name: "  Åsa   Öberg " }), { status: 200, display_name: "Åsa Öberg" });
  assert.equal((await getSessionUser()).display_name, "Åsa Öberg");
  for (const display_name of ["", " ", "…", "x".repeat(41), "ab\u202ecd", 7, null])
    assert.equal((await send(RENAME, { display_name })).status, 400, String(display_name));
  jar.clear();
  assert.equal((await send(RENAME, { display_name: "Nobody" })).status, 401);
});

test("a sign-in only ever leads to a page of this site", () => {
  assert.equal(safeNext("/guild/join/ABC?x=1#y"), "/guild/join/ABC?x=1#y");
  for (const bad of [null, "", "guild", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example", "https://evil.example"])
    assert.equal(safeNext(bad), "/", String(bad));
});
