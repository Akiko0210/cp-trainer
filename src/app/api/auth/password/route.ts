import { NextResponse } from "next/server";
import { createSession, passwordSignInEnabled } from "@/lib/auth";
import { originOf } from "@/lib/http";
import { checkPassword, createPasswordUser } from "@/lib/password";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

// POST { email, password, create? }
export async function POST(req: Request) {
  if (!passwordSignInEnabled()) return fail("Not found.", 404);
  if (req.headers.get("Origin") !== originOf(req)) return fail("Forbidden.", 403);

  const body = await req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (email.length > 254 || !/^[^\s@\0]+@[^\s@\0]+$/.test(email)) return fail("Enter a valid email.", 400);
  if (password.length < 8 || password.length > 200) return fail("Use a password of 8–200 characters.", 400);

  const user = body.create === true
    ? await createPasswordUser(email, password)
    : await checkPassword(email, password);
  if (user === null) {
    return body.create === true
      ? fail("That email already has an account. Sign in instead.", 409)
      : fail("Wrong email or password.", 401);
  }
  const response = NextResponse.json({ ok: true });
  await createSession(response, user, req.headers.get("user-agent") ?? undefined);
  return response;
}
