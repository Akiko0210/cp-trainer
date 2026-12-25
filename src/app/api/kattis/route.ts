import { getSessionUser } from "@/lib/auth";
import { workerUrl, workerToken } from "@/lib/env";

export async function POST(req: Request) {
  const user = await getSessionUser();
  const fail = (error: string, status: number) =>
    Response.json({ error }, { status });
  if (!user) return fail("Sign in first.", 401);
  const base = workerUrl(),
    token = workerToken();
  if (!base || !token)
    return fail("A configured judge worker is required.", 503);
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    Number(req.headers.get("content-length")) > 800000
  )
    return fail("Invalid request.", 400);
  const input = await req.json().catch(() => null);
  if (!input || typeof input.action !== "string")
    return fail("Specify an action.", 400);
  try {
    const res = await fetch(base + "/kattis", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(18000),
      headers: { "Content-Type": "application/json", "X-Worker-Token": token },
      body: JSON.stringify({ ...input, user: user.id }),
    });
    const body = await res.json();
    if (!res.ok)
      return fail(
        typeof body.detail === "string" && res.status !== 404
          ? body.detail
          : "Kattis service or job unavailable.",
        res.status,
      );
    return Response.json(body, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return fail(
      "Cannot reach the Kattis worker. Check submission status before retrying.",
      503,
    );
  }
}
