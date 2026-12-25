#!/usr/bin/env node
/*
  Vercel's build command (vercel.json): build, then migrate, production only.

  A non-zero exit fails the deployment, and a failed deployment is never
  promoted, so the version already live keeps serving.

  Build first: a commit that doesn't compile must not have touched the database.

  Previews never migrate. They share production's DATABASE_URL, so one would
  apply an unmerged branch's schema to the live database.

  The target is derived from DATABASE_URL, the one the pages query, and not from
  DATABASE_URL_UNPOOLED. Those two once pointed at different databases, and
  migrating the wrong one succeeds while the site stays broken.
*/
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function run(command, args, env = process.env) {
  const { status, error } = spawnSync(command, args, { stdio: "inherit", env });
  if (error) console.error(`${command}: ${error.message}`);
  if (status !== 0) process.exit(status || 1);
}

/** Neon's direct endpoint for a pooled URL. Twin of listenUrl in src/lib/realtime.ts. */
function directUrl(url) {
  return url.replace(/(@[^./?]+)-pooler\./, "$1.");
}

run("pnpm", ["build"]);

if (process.env.VERCEL_ENV !== "production") {
  console.log(`Migrations skipped: ${process.env.VERCEL_ENV ?? "local"} build.`);
} else if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set, so production cannot be migrated. Deploy stopped.");
  process.exit(1);
} else {
  run(process.execPath, [fileURLToPath(new URL("./migrate.mjs", import.meta.url))], {
    ...process.env,
    DATABASE_URL: directUrl(process.env.DATABASE_URL),
  });
}
