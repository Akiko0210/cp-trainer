import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createSession, exchangeCode, safeNext, upsertGithubUser } from "@/lib/auth";
import { originOf } from "@/lib/http";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = originOf(req);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  const jar = await cookies();
  const expected = jar.get("cpt_oauth_state")?.value;
  const next = safeNext(jar.get("cpt_oauth_next")?.value);
  jar.delete("cpt_oauth_state");
  jar.delete("cpt_oauth_next");

  // Reject anything that didn't originate from our own signin route.
  if (!code || !state || !expected || state !== expected) {
    return NextResponse.redirect(new URL("/signin?error=state", origin));
  }

  const response = NextResponse.redirect(new URL(next, origin));
  try {
    const profile = await exchangeCode(code, origin);
    const userId = await upsertGithubUser(profile);
    await createSession(response, userId, req.headers.get("user-agent") ?? undefined);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Sign-in failed.";
    return NextResponse.redirect(
      new URL(`/signin?error=${encodeURIComponent(message)}`, origin),
    );
  }

  return response;
}
