import { one } from "./db";
import { workerConfigured, workerToken } from "./env";
import { workerPost } from "./worker";

/** A saved key that Kattis hasn't turned down. The same rule as `Member.kattis`. */
export async function kattisConnected(user: number) {
  return !!(await one(
    "select 1 from kattis_connections where user_id=$1 and status<>'Rejected'",
    [user],
  ));
}

/**
 * Can this server submit to Kattis at all? Only the worker knows: it holds the
 * encryption key. Throws when the worker can't be reached, because a requirement
 * must not disappear just because nobody answered.
 */
export async function kattisJudging(user: number) {
  if (!workerConfigured() || !workerToken()) return false;
  return (await workerPost<{ enabled: boolean }>("/kattis", { user, action: "info" })).enabled;
}
