import { NextResponse } from "next/server";
import { createSession, localSignInEnabled, safeNext } from "@/lib/auth";
import { one } from "@/lib/db";
import { originOf } from "@/lib/http";

export async function POST(req: Request) {
  if (!localSignInEnabled()) {
    return new NextResponse("Not found", { status: 404 });
  }

  const origin = originOf(req);
  if (req.headers.get("Origin") !== origin) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  // Prefer the pre-existing local account so the mirrored Codeforces history
  // stays attached to whoever signs in here.
  let user = await one<{ id: number }>(
    `select id from users u where github_id is null and google_id is null
       and not exists (select from password_logins p where p.user_id = u.id)
     order by id limit 1`,
  );
  if (!user) {
    user = await one<{ id: number }>(
      `insert into users (display_name) values ('Local user') returning id`,
    );
  }

  const url = new URL(req.url);
  const response = NextResponse.redirect(
    new URL(safeNext(url.searchParams.get("next")), origin),
    303,
  );
  await createSession(response, user!.id, req.headers.get("user-agent") ?? undefined);
  return response;
}
