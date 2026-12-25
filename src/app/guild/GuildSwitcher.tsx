"use client";

import { useEffect, useState } from "react";
import { useGuildLive } from "@/components/GuildLive";
import { GUILD_KINDS } from "@/lib/guild-kind";
import type { GuildMembership } from "@/lib/guild-queries";

export default function GuildSwitcher({
  guilds,
  activeId,
}: {
  guilds: GuildMembership[];
  activeId: number;
}) {
  const { guildId: streamGuildId } = useGuildLive();
  // A different tab can change the preference while Next keeps this tab's layout mounted.
  useEffect(() => {
    if (streamGuildId !== activeId) window.location.reload();
  }, [streamGuildId, activeId]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function selectGuild(guildId: number) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/guild", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ guildId }),
      });
      if (res.ok) {
        window.location.assign("/guild");
        return;
      }
      const body = await res.json().catch(() => null);
      setError(body?.error ?? "Could not switch guilds.");
    } catch {
      setError("Could not switch guilds.");
    }
    setBusy(false);
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <label className="flex min-w-0 items-center gap-2 text-sm text-muted">
        Active guild
        <select
          value={activeId}
          disabled={busy}
          onChange={(event) => void selectGuild(Number(event.target.value))}
          className="max-w-64 rounded-lg border border-line bg-card px-2 py-1.5 text-sm text-ink"
        >
          {guilds.map((guild) => (
            <option key={guild.id} value={guild.id}>
              {guild.name} · {GUILD_KINDS[guild.kind]}
            </option>
          ))}
        </select>
      </label>
      <a href="/guild/manage" className="text-sm text-accent-dk underline-offset-2 hover:underline">
        Join or create a guild
      </a>
      {error && <p role="alert" className="text-sm text-ink">{error}</p>}
    </div>
  );
}
