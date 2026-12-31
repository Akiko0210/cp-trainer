import Link from "next/link";
import { redirect } from "next/navigation";
import JoinButton from "../../join/[code]/JoinButton";
import LinkHandle from "@/app/settings/LinkHandle";
import { Crest } from "@/components/guild-ui";
import { Card } from "@/components/ui";
import { getSessionUser } from "@/lib/auth";
import { workerConfigured } from "@/lib/env";
import { getTeamLink, teamLinkProblem } from "@/lib/team-links";

export const dynamic = "force-dynamic";

/** A Bootcamp team's invite link. Joining here joins the guild too. */
export default async function TeamLinkPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const user = await getSessionUser();
  // Sign in first, then land back here rather than on the dashboard.
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/guild/team/${code}`)}`);

  const link = await getTeamLink(code, user.id);
  const problem = teamLinkProblem(link);

  return (
    <div className="mx-auto mt-20 max-w-md">
      <Card>
        {!link || problem ? (
          <>
            <h1 className="font-display text-xl font-semibold">You can&apos;t join this team</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">{problem}</p>
            <Link
              href="/guild/manage"
              className="mt-4 inline-block rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90"
            >
              Go to guilds
            </Link>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <Crest name={link.guild} slug={link.slug} size={44} />
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold [overflow-wrap:anywhere]">
                  {link.team}
                </h1>
                <p className="truncate text-xs text-muted">Team in {link.guild}</p>
              </div>
            </div>
            <p className="mt-3 text-sm text-muted">
              {link.members.length} of 3 members: {link.members.join(", ")}
            </p>

            {link.mine ? (
              <JoinButton invite={{ team: code }} label="Open your team" to="/guild?view=teams" />
            ) : user.cf_handle ? (
              <JoinButton invite={{ team: code }} label="Join team" to="/guild?view=teams" />
            ) : (
              // Linking refreshes this page, so the invite is still here after.
              <div className="mt-4 border-t border-line pt-4">
                <p className="mb-3 text-sm">Link your Codeforces handle, then you can join.</p>
                <LinkHandle syncsOnLink={workerConfigured()} />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
