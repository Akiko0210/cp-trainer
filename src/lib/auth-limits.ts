import { createHash } from "node:crypto";
import { q } from "./db";

/* Limits on repeated password attempts and new accounts, counted in Postgres. */

type Rule = { key: string; max: number; minutes: number };

/** Counts one attempt against every rule. False when any of them is used up. */
async function allow(rules: Rule[]): Promise<boolean> {
  const hashed = rules.map((r) => createHash("sha256").update(r.key).digest("base64url"));
  const rows = await q<{ key: string; n: number }>(
    // In key order, so two attempts sharing keys can't deadlock.
    `insert into auth_limits as l (key, n, resets_at)
     select key, 1, now() + minutes * interval '1 minute'
       from unnest($1::text[], $2::int[]) as t(key, minutes) order by key
     on conflict (key) do update set
       n = case when l.resets_at <= now() then 1 else l.n + 1 end,
       resets_at = case when l.resets_at <= now() then excluded.resets_at else l.resets_at end
     returning key, n`,
    [hashed, rules.map((r) => r.minutes)],
  );
  const used = new Map(rows.map((r) => [r.key, r.n]));
  return rules.every((r, i) => used.get(hashed[i])! <= r.max);
}

/*
  Vercel and Caddy both replace whatever X-Forwarded-For the visitor sent. Behind
  a proxy that doesn't, the address can be faked, which is why each username also
  has a limit of its own.
*/
function address(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

// A whole club can share one address, so that limit is the loose one. The limit
// per username is above the one per username and address, so that a stranger
// guessing from elsewhere doesn't quickly lock the owner out.
export function allowSignIn(req: Request, username: string): Promise<boolean> {
  const ip = address(req);
  return allow([
    { key: `signin:${username}:${ip}`, max: 10, minutes: 15 },
    { key: `signin:${username}`, max: 50, minutes: 60 },
    { key: `signin-ip:${ip}`, max: 100, minutes: 15 },
  ]);
}

export function allowSignUp(req: Request): Promise<boolean> {
  return allow([{ key: `signup-ip:${address(req)}`, max: 40, minutes: 60 }]);
}

export function allowPasswordChange(userId: number): Promise<boolean> {
  return allow([{ key: `change:${userId}`, max: 10, minutes: 15 }]);
}
