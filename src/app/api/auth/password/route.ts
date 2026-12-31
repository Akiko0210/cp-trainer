import { NextResponse } from "next/server";
import { createSession, getSessionUser, passwordSignInEnabled } from "@/lib/auth";
import { allowPasswordChange, allowSignIn, allowSignUp } from "@/lib/auth-limits";
import { originOf } from "@/lib/http";
import {
  addPassword,
  changePassword,
  checkPassword,
  createPasswordUser,
  PASSWORD_HINT,
  USERNAME_HINT,
  usernameOf,
  validPassword,
  validUsername,
} from "@/lib/password";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const TAKEN = "That username is taken.";
const SLOW_DOWN = "Too many tries. Wait a while, then try again.";

function refuse(req: Request) {
  if (!passwordSignInEnabled()) return fail("Not found.", 404);
  if (req.headers.get("Origin") !== originOf(req)) return fail("Forbidden.", 403);
  return null;
}

async function signedIn(req: Request, userId: number) {
  const response = NextResponse.json({ ok: true });
  await createSession(response, userId, req.headers.get("user-agent") ?? undefined);
  return response;
}

/** Sign in, or sign up with `create`. { username, password, create? } */
export async function POST(req: Request) {
  const refused = refuse(req);
  if (refused) return refused;
  const body = await req.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = body?.password;

  if (body?.create === true) {
    if (!validUsername(username)) return fail(USERNAME_HINT, 400);
    if (!validPassword(password)) return fail(PASSWORD_HINT, 400);
    if (!(await allowSignUp(req))) return fail(SLOW_DOWN, 429);
    const user = await createPasswordUser(username, password);
    return user === null ? fail(TAKEN, 409) : signedIn(req, user);
  }

  // Looser than for a new account: accounts from local testing have an email here.
  if (!username || username.length > 254 || username.includes("\0") || !validPassword(password))
    return fail("Wrong username or password.", 401);
  if (!(await allowSignIn(req, username.toLowerCase()))) return fail(SLOW_DOWN, 429);
  const user = await checkPassword(username, password);
  return user === null ? fail("Wrong username or password.", 401) : signedIn(req, user);
}

/** From Settings: add a login { username, password }, or change its password { current, password }. */
export async function PUT(req: Request) {
  const refused = refuse(req);
  if (refused) return refused;
  const user = await getSessionUser();
  if (!user) return fail("Sign in first.", 401);
  const body = await req.json().catch(() => null);
  const password = body?.password;
  if (!validPassword(password)) return fail(PASSWORD_HINT, 400);

  if (await usernameOf(user.id)) {
    if (!(await allowPasswordChange(user.id))) return fail(SLOW_DOWN, 429);
    const current = typeof body.current === "string" ? body.current.slice(0, 200) : "";
    // Every session is gone now, this one included, so start a new one.
    return (await changePassword(user.id, current, password))
      ? signedIn(req, user.id)
      : fail("That isn't your current password.", 403);
  }
  const username = typeof body.username === "string" ? body.username.trim() : "";
  if (!validUsername(username)) return fail(USERNAME_HINT, 400);
  return (await addPassword(user.id, username, password)) ? NextResponse.json({ ok: true }) : fail(TAKEN, 409);
}
