"use client";

import { useState } from "react";
import { Card, Empty } from "@/components/ui";
import { Crest } from "@/components/guild-ui";
import { GUILD_KINDS } from "@/lib/guild-kind";
import type { GuildMembership } from "@/lib/guild-queries";
import GuildDialog from "./GuildDialog";
import LeaveGuild from "./LeaveGuild";
import { openGuild } from "./open-guild";

const ROLES = { leader: "Leader", officer: "Officer", member: "Member" } as const;

/* Every guild you belong to, one row each. Picking a row makes it the active guild. */
export default function GuildList({
  guilds,
  activeId,
  linked,
  syncsOnLink,
}: {
  guilds: GuildMembership[];
  activeId: number | null;
  /** Has a Codeforces handle, which creating or joining a guild needs. */
  linked: boolean;
  syncsOnLink: boolean;
}) {
  const [dialog, setDialog] = useState<"join" | "create" | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function open(id: number) {
    setOpening(id);
    setError("");
    setError(await openGuild(id));
    setOpening(null);
  }

  return (
    <div className="pt-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-[26px] font-semibold tracking-tight">
          Your guilds
        </h1>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setDialog("join")}
            className="rounded-xl border border-line bg-card px-4 py-2.5 text-sm font-medium hover:bg-card-2"
          >
            Join a guild
          </button>
          <button
            type="button"
            onClick={() => setDialog("create")}
            className="rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90"
          >
            Create new guild
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mb-3 text-sm text-ink">{error}</p>}

      {guilds.length === 0 ? (
        <Card>
          <Empty title="You're not in a guild yet">
            Join one with an invite code, or create your own and invite people.
          </Empty>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {guilds.map((guild) => (
            <li key={guild.id}>
              <button
                type="button"
                onClick={() => void open(guild.id)}
                disabled={opening !== null}
                className="flex w-full items-center gap-4 rounded-(--radius-card) border border-line bg-card p-4 text-left transition-colors hover:border-accent/50 hover:bg-card-2 disabled:opacity-60"
              >
                <Crest name={guild.name} slug={guild.slug} size={44} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{guild.name}</span>
                    {guild.id === activeId && (
                      <span className="shrink-0 rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent-dk">
                        Active
                      </span>
                    )}
                  </span>
                  {guild.tagline && (
                    <span className="mt-0.5 block truncate text-sm text-muted">
                      {guild.tagline}
                    </span>
                  )}
                  <span className="mt-1 block text-xs text-muted">
                    {GUILD_KINDS[guild.kind]} · {guild.my_role && ROLES[guild.my_role]} ·{" "}
                    <span className="num">{guild.member_count}</span>{" "}
                    {guild.member_count === 1 ? "member" : "members"}
                  </span>
                </span>
                <span aria-hidden className="shrink-0 text-muted">
                  {opening === guild.id ? "…" : "→"}
                </span>
              </button>
              {guild.kind === "icpc_bootcamp" && guild.id === activeId && (
                <div className="mt-2 flex justify-end">
                  <LeaveGuild
                    guildId={guild.id}
                    name={guild.name}
                    isLeader={guild.my_role === "leader"}
                    lastMember={guild.member_count === 1}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {dialog && (
        <GuildDialog
          kind={dialog}
          linked={linked}
          syncsOnLink={syncsOnLink}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
