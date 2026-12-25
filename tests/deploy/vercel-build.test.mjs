/*
  What a Vercel deploy does to the database. Runs the real build script and the
  real migration runner on a copy of the repo's db/, with `pnpm build` stubbed.

    DATABASE_URL=postgresql://…@localhost:5488/postgres pnpm test:deploy

  Creates and drops its own cp_deploy_* databases on that server.
*/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const server = new URL(process.env.DATABASE_URL ?? "postgresql://cp:cp@localhost:5488/postgres");
if (!["localhost", "127.0.0.1"].includes(server.hostname))
  throw new Error("Point DATABASE_URL at a local Postgres server.");

const cleanups = [];
after(async () => {
  for (const undo of cleanups.reverse()) await undo();
});

async function query(url, sql) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

async function database() {
  const name = `cp_deploy_${randomBytes(5).toString("hex")}`;
  await query(server.href, `create database ${name}`);
  cleanups.push(() => query(server.href, `drop database ${name} with (force)`));
  const url = new URL(server);
  url.pathname = `/${name}`;
  return url.href;
}

/** A copy of what the scripts read, with extra migrations and a stub `pnpm`. */
function checkout({ migrations = {}, build = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cp-deploy-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(repo, "db"), join(root, "db"), { recursive: true });
  cpSync(join(repo, "scripts"), join(root, "scripts"), { recursive: true });
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
  for (const [file, sql] of Object.entries(migrations))
    writeFileSync(join(root, "db/migrations", file), sql);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/pnpm"), `#!/bin/sh\necho "BUILD $*"\nexit ${build}\n`, { mode: 0o755 });
  return root;
}

function deploy(root, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, "scripts/vercel-build.mjs")], {
      env: { PATH: `${join(root, "bin")}${delimiter}${process.env.PATH}`, ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}

const production = (url) => ({ VERCEL_ENV: "production", DATABASE_URL: url });
const tables = async (url) =>
  (await query(url, "select tablename from pg_tables where schemaname = 'public'")).map((r) => r.tablename);

test("a production deploy migrates, and the next one has nothing to do", async () => {
  const url = await database();
  const root = checkout();
  const first = await deploy(root, production(url));
  assert.equal(first.code, 0, first.out);
  assert.ok(first.out.indexOf("BUILD build") < first.out.indexOf("schema.sql"), "builds first");
  assert.ok((await tables(url)).includes("guild_memberships"));

  const again = await deploy(root, production(url));
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /009_bootcamp\.sql \(already applied\)/);
});

test("a failing migration fails the deploy and leaves nothing behind", async () => {
  const url = await database();
  const good = checkout();
  assert.equal((await deploy(good, production(url))).code, 0);

  const bad = checkout({
    migrations: { "999_bad.sql": "create table half_done (id int); select * from no_such_table;" },
  });
  const result = await deploy(bad, production(url));
  assert.notEqual(result.code, 0);
  assert.match(result.out, /999_bad\.sql failed: relation "no_such_table" does not exist/);
  assert.ok(!(await tables(url)).includes("half_done"));
  assert.deepEqual(await query(url, "select 1 from schema_migrations where filename = '999_bad.sql'"), []);
});

test("a failed build never reaches the database", async () => {
  const url = await database();
  const result = await deploy(checkout({ build: 7 }), production(url));
  assert.equal(result.code, 7);
  assert.deepEqual(await tables(url), []);
});

test("preview and local builds never migrate", async () => {
  const url = await database();
  const root = checkout();
  for (const env of [{ VERCEL_ENV: "preview" }, { VERCEL_ENV: "development" }, {}]) {
    const result = await deploy(root, { ...env, DATABASE_URL: url });
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /Migrations skipped/);
  }
  assert.deepEqual(await tables(url), []);
});

test("production without DATABASE_URL, or with one that is unreachable, stops", async () => {
  const root = checkout();
  const missing = await deploy(root, { VERCEL_ENV: "production" });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /DATABASE_URL is not set/);
  const dead = await deploy(root, production("postgresql://u:p@127.0.0.1:1/none"));
  assert.notEqual(dead.code, 0);
});

test("a pooled Neon URL is migrated through its direct endpoint, not the UNPOOLED variable", async () => {
  const result = await deploy(checkout(), {
    ...production("postgresql://u:secret@ep-a-b-1-pooler.invalid/neondb"),
    DATABASE_URL_UNPOOLED: "postgresql://u:secret@ep-other.invalid/neondb",
  });
  assert.notEqual(result.code, 0);
  assert.match(result.out, /@ep-a-b-1\.invalid\/neondb/);
  assert.doesNotMatch(result.out, /secret|ep-other/);
});

test("two deploys at once apply each migration exactly once", async () => {
  const url = await database();
  const root = checkout({
    migrations: { "998_once.sql": "create table once (id int); select pg_sleep(0.5);" },
  });
  const results = await Promise.all([1, 2].map(() => deploy(root, production(url))));
  for (const r of results) assert.equal(r.code, 0, r.out);
  assert.equal(results.filter((r) => /998_once\.sql \(already applied\)/.test(r.out)).length, 1);
});
