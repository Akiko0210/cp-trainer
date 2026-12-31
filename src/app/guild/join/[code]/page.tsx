import Link from "next/link";
import { redirect } from "next/navigation";
import JoinButton from "./JoinButton";
import LinkHandle from "@/app/settings/LinkHandle";
import { Crest } from "@/components/guild-ui";
import { Card } from "@/components/ui";
import { getSessionUser } from "@/lib/auth";
import { workerConfigured } from "@/lib/env";
import { getGuildByCode } from "@/lib/guild-queries";
import { GUILD_KINDS } from "@/lib/guild-kind";

export const dynamic = "force-dynamic";

export default async function JoinPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const user = await getSessionUser();
  // Sign in first, then land back here rather than on the dashboard.
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/guild/join/${code}`)}`);

  const guild = await getGuildByCode(code, user.id);

  return (
    <div className="mx-auto mt-20 max-w-md">
      <Card>
        {!guild ? (
          <>
            <h1 className="font-display text-xl font-semibold">
              That invite doesn&apos;t work
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              No guild has the code{" "}
              <span className="num tracking-widest">{code.toUpperCase()}</span>.
              It may have been rotated — ask whoever sent it for a fresh link.
            </p>
            <Link
              href="/guild"
              className="mt-4 inline-block rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90"
            >
              Back to guilds
            </Link>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <Crest name={guild.name} slug={guild.slug} size={44} />
              <div className="min-w-0">
                <h1 className="font-display truncate text-xl font-semibold">
                  {guild.name}
                </h1>
                <p className="num text-xs text-muted">
                  {GUILD_KINDS[guild.kind]} · {guild.member_count} member
                  {guild.member_count === 1 ? "" : "s"}
                </p>
              </div>
            </div>
            {guild.tagline && (
              <p className="mt-3 text-sm text-muted">{guild.tagline}</p>
            )}

            {user.cf_handle || guild.my_role !== null ? (
              <JoinButton
                invite={{ code }}
                label={guild.my_role !== null ? "Open guild" : "Join guild"}
              />
            ) : (
              // Linking refreshes this page, so the invite is still here after.
              <div className="mt-4 border-t border-line pt-4">
                <p className="mb-3 text-sm">
                  Link your Codeforces handle, then you can join.
                </p>
                <LinkHandle syncsOnLink={workerConfigured()} />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
