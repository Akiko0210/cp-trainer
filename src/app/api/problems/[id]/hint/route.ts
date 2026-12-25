import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/queries";
import { getHint } from "@/lib/technique-queries";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const id = Number((await params).id);
  const hint = Number.isSafeInteger(id) ? await getHint(user.id, id) : null;
  if (hint === "live")
    return NextResponse.json(
      { error: "Hints are off while you're competing on this problem." },
      { status: 403 },
    );
  if (!hint) return NextResponse.json({ error: "No hint for this problem yet." }, { status: 404 });
  return NextResponse.json(hint);
}
