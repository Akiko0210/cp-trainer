import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { cache } from "react";
import { one, q } from "./db";

/*
  Who is signed in: accounts and server-side sessions.

  People sign in with GitHub, Google (the round trip for both is in oauth.ts) or
  a username and password (password.ts). One account can have all three. They are only ever
  joined from Settings by someone already signed in, never by a matching email
  address, because that could hand one person another's account.

  Sessions are an opaque random token in an HTTP-only cookie, with the row in
  Postgres as the source of truth so a session can be revoked server-side.
*/

const COOKIE = "cpt_session";
const SESSION_DAYS = 30;
// A paired device (the menu bar app) shouldn't be signed out every month.
const DEVICE_DAYS = 365;

export type SessionUser = {
  id: number;
  github_login: string | null;
  display_name: string | null;
  avatar_url: string | null;
  cf_handle: string | null;
  cf_rating: number | null;
  cf_rank: string | null;
  ability_estimate: number | null;
};

export function oauthConfigured(): boolean {
  return !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
}

// For testing in `next dev`. A production build can't turn it on.
export function localSignInEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.ENABLE_LOCAL_SIGNIN === "1";
}

export function passwordSignInEnabled(): boolean {
  return process.env.ENABLE_PASSWORD_SIGNIN === "1";
}

export function authorizeUrl(state: string, origin: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID ?? "",
    redirect_uri: `${origin}/api/auth/callback`,
    scope: "read:user user:email",
    state,
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}

/** Exchange the callback code for a GitHub profile. */
export async function exchangeCode(
  code: string,
  origin: string,
): Promise<{ id: number; login: string; name: string | null; avatar_url: string; email: string | null }> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${origin}/api/auth/callback`,
    }),
  });
  const token = (await tokenRes.json()) as {
    access_token?: string;
    error_description?: string;
  };
  if (!token.access_token) {
    throw new Error(token.error_description ?? "GitHub declined the sign-in.");
  }
  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!userRes.ok) throw new Error("Couldn't read your GitHub profile.");
  return userRes.json();
}

/** Upsert the GitHub identity into `users` and return the row id. */
export async function upsertGithubUser(profile: {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
  email: string | null;
}): Promise<number> {
  // One-time adoption of the pre-auth local account. v1 created a single
  // anonymous user row holding the whole mirrored Codeforces history; without
  // this, the first GitHub sign-in would mint a fresh row and silently orphan
  // thousands of submissions and every mastery estimate.
  const existing = await one<{ id: number }>(
    "select id from users where github_id = $1",
    [profile.id],
  );
  if (!existing) {
    const orphan = await one<{ id: number; n: number }>(
      // An account with another sign-in already belongs to someone, so never adopt one.
      `with local as (
         select id, cf_handle from users u where github_id is null and google_id is null
           and not exists (select from password_logins p where p.user_id = u.id)
       )
       select id, (select count(*) from local)::int as n
       from local where cf_handle is not null order by id limit 1`,
    );
    if (orphan && orphan.n === 1) {
      await q(
        `update users set github_id = $1, github_login = $2,
           display_name = coalesce(display_name, $3), avatar_url = $4,
           email = coalesce($5, email), last_seen_at = now()
         where id = $6`,
        [profile.id, profile.login, profile.name ?? profile.login,
         profile.avatar_url, profile.email, orphan.id],
      );
      return orphan.id;
    }
  }

  const row = await one<{ id: number }>(
    `insert into users (github_id, github_login, display_name, avatar_url, email, last_seen_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (github_id) do update set
       github_login = excluded.github_login,
       display_name = coalesce(users.display_name, excluded.display_name),
       avatar_url = excluded.avatar_url,
       email = coalesce(excluded.email, users.email),
       last_seen_at = now()
     returning id`,
    [profile.id, profile.login, profile.name ?? profile.login, profile.avatar_url, profile.email],
  );
  return row!.id;
}

export async function createSession(response: NextResponse, userId: number, userAgent?: string) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await q(
    `insert into sessions (token, user_id, expires_at, user_agent)
     values ($1, $2, $3, $4)`,
    [token, userId, expires, userAgent ?? null],
  );
  // Sign-in is a good moment to take out the rubbish: expired rows are dead
  // weight and nothing else ever deletes them.
  await q(
    `with old as (
       select key from auth_limits where resets_at < now() for update skip locked
     ), limits as (
       delete from auth_limits l using old where l.key = old.key
     )
     delete from sessions where expires_at < now()`,
  );
  response.cookies.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await q("delete from sessions where token = $1", [token]);
  jar.delete(COOKIE);
}

/**
 * The signed-in user, or null. Every page and API route goes through this —
 * it replaces v1's `select * from users limit 1`.
 *
 * Memoised per request (React `cache`): the layout and the page both ask, and
 * against a hosted Postgres each duplicate lookup is a full network round
 * trip. The scope is a single render, so a session revoked mid-request is
 * still gone on the next one.
 */
export const getSessionUser = cache(
  async (): Promise<SessionUser | null> => {
    const jar = await cookies();
    const token = jar.get(COOKIE)?.value;
    if (!token) return null;
    return one<SessionUser>(
      `select u.id, u.github_login, u.display_name, u.avatar_url, u.cf_handle,
            u.cf_rating, u.cf_rank, u.ability_estimate
     from sessions s join users u on u.id = s.user_id
     where s.token = $1 and s.expires_at > now()`,
      [token],
    );
  },
);

/**
 * Mint a long-lived token for a headless client — today, the macOS menu bar
 * app. It is an ordinary session row, so it shows up in the same table, expires
 * on its own, and can be revoked by deleting it. The value is returned once and
 * never stored anywhere else.
 */
export async function createDeviceToken(
  userId: number,
  label: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await q(
    `insert into sessions (token, user_id, expires_at, user_agent)
     values ($1, $2, $3, $4)`,
    [token, userId, new Date(Date.now() + DEVICE_DAYS * 86400_000), label],
  );
  return token;
}

/**
 * The user behind either a session cookie or `Authorization: Bearer <token>`.
 *
 * The menu bar app can't hold a cookie — it isn't a browser and never completes
 * an OAuth round trip — so read-only endpoints it polls accept a bearer token
 * instead. Only pass `req` on endpoints that are safe for a device to read;
 * everything that writes stays cookie-only, where SameSite protects it.
 */
export async function getRequestUser(req: Request): Promise<SessionUser | null> {
  const header = req.headers.get("authorization");
  const bearer = header?.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : null;
  if (bearer) {
    const user = await one<SessionUser>(
      `select u.id, u.github_login, u.display_name, u.avatar_url, u.cf_handle,
              u.cf_rating, u.cf_rank, u.ability_estimate
       from sessions s join users u on u.id = s.user_id
       where s.token = $1 and s.expires_at > now()`,
      [bearer],
    );
    if (user) return user;
  }
  return getSessionUser();
}

/** Throwing variant for API routes. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new UnauthorizedError();
  return user;
}

export class UnauthorizedError extends Error {
  constructor() {
    super("Sign in to do that.");
  }
}

/**
 * Sanitise a post-sign-in redirect target. Only same-site absolute paths are
 * allowed: an open redirect here would let an invite link that looks like ours
 * bounce a member straight out to somebody else's page after they authenticate.
 * `//evil.example` is a protocol-relative URL, and browsers read `/\evil.example`
 * and a tab between the slashes the same way, so let the URL parser decide.
 */
export function safeNext(value: string | null | undefined): string {
  if (!value?.startsWith("/") || !URL.canParse(value, "http://here.invalid")) return "/";
  const url = new URL(value, "http://here.invalid");
  const path = url.pathname + url.search + url.hash;
  return url.origin === "http://here.invalid" && !path.startsWith("//") ? path : "/";
}

export function newInviteCode(): string {
  // Ambiguity-free alphabet: no O/0, I/1, so a code read aloud in a club
  // meeting or written on a whiteboard survives the trip.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}
