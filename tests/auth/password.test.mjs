/* Email and password sign-in: local testing only, and never a way into someone else's account. */
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { POST } from "../../src/app/api/auth/password/route.ts";
import { POST as LOCAL } from "../../src/app/api/auth/local/route.ts";
import { getSessionUser, localSignInEnabled, upsertGithubUser } from "../../src/lib/auth.ts";
import { jar } from "../support/next-stubs.mjs";
import { one, pool, q, uniq } from "../support/camp.mjs";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery";
after(() => pool.end());
beforeEach(() => {
  jar.clear();
  Object.assign(process.env, {
    NODE_ENV: "development", ENABLE_PASSWORD_SIGNIN: "1", ENABLE_LOCAL_SIGNIN: "1",
    GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret",
  });
  delete process.env.PUBLIC_ORIGIN;
});

async function post(body, { origin = ORIGIN } = {}) {
  const res = await POST(new Request(`${ORIGIN}/api/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin && { Origin: origin }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { status: res.status, ...(await res.json()) };
}
const newEmail = () => `${uniq("mail")}@example.test`;

test("an account can be created, then signed in to with its password only", async () => {
  const email = newEmail();
  assert.equal((await post({ email, password: PASSWORD, create: true })).status, 200);
  const created = jar.get("cpt_session");
  assert.ok(created);
  const { user_id, hash } = await one("select user_id, hash from password_logins where email=$1", [email]);
  assert.ok(!hash.includes(PASSWORD));

  jar.clear();
  assert.equal((await post({ email, password: PASSWORD + "!" })).status, 401);
  assert.equal(jar.size, 0);
  assert.equal((await post({ email: ` ${email.toUpperCase()} `, password: PASSWORD })).status, 200);
  assert.notEqual(jar.get("cpt_session"), created);
  assert.equal((await getSessionUser()).id, user_id);
});

test("a taken email is refused and leaves no spare user behind", async () => {
  const email = newEmail();
  await post({ email, password: PASSWORD, create: true });
  jar.clear();
  assert.equal((await post({ email, password: "another password", create: true })).status, 409);
  assert.equal(jar.size, 0);
  assert.equal((await one("select count(*)::int n from users where email=$1", [email])).n, 1);
  assert.equal((await post({ email, password: PASSWORD })).status, 200);
});

test("a wrong password and an unknown email look the same", async () => {
  const email = newEmail();
  await post({ email, password: PASSWORD, create: true });
  const wrong = await post({ email, password: "not the password" });
  assert.deepEqual(wrong, await post({ email: newEmail(), password: PASSWORD }));
  assert.equal(wrong.status, 401);
});

test("two people get different hashes for the same password", async () => {
  const emails = [newEmail(), newEmail()];
  for (const email of emails) await post({ email, password: PASSWORD, create: true });
  const rows = await q("select hash from password_logins where email = any($1)", [emails]);
  assert.notEqual(rows[0].hash, rows[1].hash);
});

test("bad input is refused", async () => {
  for (const body of ["", "null", "[]", {}, { email: "nope", password: PASSWORD },
    { email: "a\0@example.test", password: PASSWORD }, { email: ["a@b.test"], password: PASSWORD },
    { email: newEmail(), password: "short" }, { email: newEmail(), password: "x".repeat(201) }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
});

test("other sites can't post the form", async () => {
  for (const origin of ["https://evil.example", null])
    assert.equal((await post({ email: newEmail(), password: PASSWORD, create: true }, { origin })).status, 403);
});

test("it exists only in development, and only when switched on", async () => {
  const email = newEmail();
  await post({ email, password: PASSWORD, create: true });
  jar.clear();
  process.env.ENABLE_PASSWORD_SIGNIN = "0";
  assert.equal((await post({ email, password: PASSWORD })).status, 404);
  process.env.ENABLE_PASSWORD_SIGNIN = "1";
  process.env.NODE_ENV = "production";
  assert.equal((await post({ email, password: PASSWORD })).status, 404);
  assert.equal(localSignInEnabled(), false);
  assert.equal(jar.size, 0);
});

test("neither the local button nor GitHub takes over an email account", async () => {
  // Alone in the database, so that it would be the only candidate for both.
  await q("update users set github_id = -id where github_id is null");
  const email = newEmail();
  await post({ email, password: PASSWORD, create: true });
  const mine = (await getSessionUser()).id;
  await q("update users set cf_handle=$2 where id=$1", [mine, uniq("cf_")]);

  const github = await upsertGithubUser({
    id: Date.now(), login: uniq("gh_"), name: null, avatar_url: "", email,
  });
  assert.notEqual(github, mine);
  const res = await LOCAL(new Request(`${ORIGIN}/api/auth/local`, { method: "POST", headers: { Origin: ORIGIN } }));
  assert.equal(res.status, 303);
  assert.notEqual((await getSessionUser()).id, mine);
});
