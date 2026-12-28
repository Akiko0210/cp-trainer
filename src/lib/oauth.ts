import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  authorizeUrl,
  createSession,
  exchangeCode,
  getSessionUser,
  oauthConfigured,
  safeNext,
  upsertGithubUser,
} from "./auth";
import { one } from "./db";
import { cleanName, NAME_MAX } from "./display-name";
import { originOf } from "./http";

/*
  The round trip to GitHub or Google, used both to sign in and to connect a
  second sign-in from Settings.
*/

export type Provider = "github" | "google";

/** What we need to remember until the provider sends the visitor back. */
type Flow = {
  provider: Provider;
  // Checked against the one that comes back: that's the CSRF guard.
  state: string;
  // The provider won't carry this for us, and it is what makes an invite link
  // work for someone who wasn't signed in yet.
  next: string;
  // Set when this user is adding a sign-in instead of signing in.
  connect: number | null;
};

const COOKIE = "cpt_oauth";

export function googleConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function providerConfigured(provider: Provider): boolean {
  return provider === "google" ? googleConfigured() : oauthConfigured();
}

const googleCallback = (origin: string) => `${origin}/api/auth/google/callback`;

function googleAuthorizeUrl(state: string, origin: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: googleCallback(origin),
    response_type: "code",
    scope: "openid email profile",
    state,
    // Without this Google silently reuses the last account, which is a trap on a
    // shared computer.
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export type GoogleProfile = {
  sub: string;
  name?: string | null;
  picture?: string | null;
  email?: string | null;
};

async function googleProfile(code: string, origin: string): Promise<GoogleProfile> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      code,
      grant_type: "authorization_code",
      redirect_uri: googleCallback(origin),
    }),
  });
  const token = (await tokenRes.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!token.access_token) throw new Error(`Google: ${token.error_description ?? token.error ?? tokenRes.status}`);
  const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const profile = (await userRes.json().catch(() => null)) as GoogleProfile | null;
  if (!userRes.ok || typeof profile?.sub !== "string" || !profile.sub)
    throw new Error(`Google profile: ${userRes.status}`);
  return profile;
}

/** Find or create the account for a Google identity. Its name is only a starting point. */
export async function upsertGoogleUser(profile: GoogleProfile): Promise<number> {
  const name = cleanName([...(profile.name ?? "")].slice(0, NAME_MAX).join("")) ?? "New member";
  const row = await one<{ id: number }>(
    `insert into users (google_id, display_name, avatar_url, email, last_seen_at)
     values ($1, $2, $3, $4, now())
     on conflict (google_id) do update set
       -- GitHub's picture wins on an account that has both.
       avatar_url = case when users.github_id is null
                         then coalesce(excluded.avatar_url, users.avatar_url)
                         else users.avatar_url end,
       email = coalesce(users.email, excluded.email),
       last_seen_at = now()
     returning id`,
    [profile.sub, name, profile.picture ?? null, profile.email ?? null],
  );
  return row!.id;
}

/**
 * Add an identity to an account. "taken" when another account has it already,
 * "other" when this account is connected to a different one.
 */
export async function connectIdentity(
  userId: number,
  identity:
    | { provider: "google"; profile: GoogleProfile }
    | { provider: "github"; profile: Awaited<ReturnType<typeof exchangeCode>> },
): Promise<"connected" | "taken" | "other"> {
  const { profile } = identity;
  try {
    const row = identity.provider === "google"
      ? await one(
          `update users set google_id = $2, avatar_url = coalesce(avatar_url, $3), email = coalesce(email, $4)
            where id = $1 and (google_id is null or google_id = $2) returning id`,
          [userId, identity.profile.sub, identity.profile.picture ?? null, profile.email ?? null],
        )
      : await one(
          `update users set github_id = $2, github_login = $3, avatar_url = $4, email = coalesce(email, $5)
            where id = $1 and (github_id is null or github_id = $2) returning id`,
          [userId, identity.profile.id, identity.profile.login, identity.profile.avatar_url, profile.email ?? null],
        );
    return row ? "connected" : "other";
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return "taken";
    throw error;
  }
}

/** Where to send someone when it didn't work. The pages turn the code into words. */
function failure(origin: string, error: string, flow?: Flow | null): NextResponse {
  if (flow?.connect) return NextResponse.redirect(new URL(`/settings?error=${error}`, origin), 303);
  const next = flow && flow.next !== "/" ? `&next=${encodeURIComponent(flow.next)}` : "";
  return NextResponse.redirect(new URL(`/signin?error=${error}${next}`, origin), 303);
}

async function start(req: Request, provider: Provider, connect: number | null) {
  const origin = originOf(req);
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  const flow: Flow = { provider, state: randomBytes(16).toString("base64url"), next, connect };
  if (!providerConfigured(provider)) return failure(origin, "unconfigured", flow);
  (await cookies()).set(COOKIE, JSON.stringify(flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  const url = provider === "google" ? googleAuthorizeUrl : authorizeUrl;
  return NextResponse.redirect(url(flow.state, origin), 303);
}

export const startSignIn = (req: Request, provider: Provider) => start(req, provider, null);

/** A form post from Settings, so that no other site can start it. */
export async function startConnect(req: Request, provider: Provider): Promise<NextResponse> {
  const origin = originOf(req);
  if (req.headers.get("Origin") !== origin) return new NextResponse("Forbidden", { status: 403 });
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/signin?next=/settings", origin), 303);
  return start(req, provider, user.id);
}

async function takeFlow(): Promise<Flow | null> {
  const jar = await cookies();
  const value = jar.get(COOKIE)?.value;
  jar.delete(COOKIE);
  try {
    const flow = JSON.parse(value ?? "null") as Flow | null;
    // The cookie is the visitor's to edit, so trust nothing in it further than this.
    return flow && { ...flow, next: safeNext(typeof flow.next === "string" ? flow.next : null) };
  } catch {
    return null;
  }
}

export async function finish(req: Request, provider: Provider): Promise<NextResponse> {
  const origin = originOf(req);
  const params = new URL(req.url).searchParams;
  const flow = await takeFlow();
  // Reject anything that didn't originate from our own routes.
  if (!flow?.state || flow.provider !== provider || params.get("state") !== flow.state)
    return failure(origin, "state");
  const code = params.get("code");
  if (!code) return failure(origin, params.get("error") === "access_denied" ? "cancelled" : "failed", flow);

  try {
    const identity = provider === "google"
      ? { provider, profile: await googleProfile(code, origin) }
      : { provider, profile: await exchangeCode(code, origin) };

    if (flow.connect) {
      // Still the person who pressed Connect, not someone who signed in since.
      const user = await getSessionUser();
      if (!user || user.id !== flow.connect) return failure(origin, "state");
      const result = await connectIdentity(user.id, identity);
      return result === "connected"
        ? NextResponse.redirect(new URL("/settings", origin), 303)
        : failure(origin, result, flow);
    }

    const userId = identity.provider === "google"
      ? await upsertGoogleUser(identity.profile)
      : await upsertGithubUser(identity.profile);
    const response = NextResponse.redirect(new URL(flow.next, origin), 303);
    await createSession(response, userId, req.headers.get("user-agent") ?? undefined);
    return response;
  } catch (error) {
    console.error(`${provider} sign-in failed:`, error);
    return failure(origin, "failed", flow);
  }
}
