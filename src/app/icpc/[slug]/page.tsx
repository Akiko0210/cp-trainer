import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  getContest,
  getLastSessionId,
  getOpenSession,
  getSetDetail,
} from "@/lib/icpc-queries";
import { getCurrentUser } from "@/lib/queries";
import ContestRoom from "./ContestRoom";
import Results from "./Results";
import SetClient from "./SetClient";

export const dynamic = "force-dynamic";

export default async function SetPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ p?: string }>;
}) {
  const [{ slug }, { p: tab }] = await Promise.all([params, searchParams]);
  const user = await getCurrentUser();
  if (!user) redirect("/signin");

  const detail = await getSetDetail(user.id, decodeURIComponent(slug));
  if (!detail) notFound();

  const open = await getOpenSession(user.id);
  // Only treat the session as this set's contest if it actually is.
  const session = open && open.set_id === detail.set.id ? open : null;
  const shown = session?.id ?? (await getLastSessionId(user.id, detail.set.id));
  const contest = shown ? await getContest(user.id, shown) : null;

  return (
    <div className="pt-6">
      <nav className="mb-4 text-sm text-muted" aria-label="Breadcrumb">
        <Link href="/icpc" className="hover:text-ink">
          ICPC practice
        </Link>
        <span className="mx-2">/</span>
        <span className="text-ink">{detail.set.name}</span>
      </nav>

      {open && !session && (
        <div
          className="mb-4 rounded-(--radius-card) border px-4 py-3 text-sm"
          style={{ borderColor: "var(--icpc)", backgroundColor: "var(--icpc-soft)" }}
        >
          You have a contest running on{" "}
          <Link
            href={`/icpc/${encodeURIComponent(open.set_slug)}`}
            className="font-medium underline underline-offset-2"
          >
            {open.set_name}
          </Link>
          . Finish it before starting another.
        </div>
      )}

      {session && contest && !contest.over ? (
        <ContestRoom
          key={contest.id}
          user={user.id}
          set={detail.set}
          problems={detail.problems}
          initial={contest}
          tab={tab}
        />
      ) : (
        <SetClient
          set={detail.set}
          problems={detail.problems}
          otherContestRunning={!!open && !session}
        >
          {contest && (
            <Results key={contest.id} initial={contest} problems={detail.problems} />
          )}
        </SetClient>
      )}
    </div>
  );
}
