"use client";

import { useState } from "react";
import type { Guild } from "@/lib/guild-queries";
import { leaveEffects } from "@/lib/leave-guild";

/*
  A quiet link at the foot of the standings, in the same spot for every kind of
  guild: Standings in a club, League in a Bootcamp. It says what will happen
  before it happens.
*/
export default function LeaveGuild({ guild }: { guild: Guild }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function leave() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/guild?guild=${guild.id}`, { method: "DELETE" });
      if (res.ok) {
        // A full load, so every saved copy of the guild goes too.
        window.location.assign("/guild/manage");
        return;
      }
      const body = await res.json().catch(() => null);
      setError(body?.error ?? "Could not leave the guild.");
    } catch {
      setError("Could not leave the guild.");
    }
    setBusy(false);
  }

  return (
    <div className="mt-10 border-t border-line pt-4 text-xs">
      {!confirming ? (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="text-muted underline underline-offset-2 hover:text-ink"
        >
          Leave {guild.name}
        </button>
      ) : (
        <div role="group" aria-label={`Leave ${guild.name}`}>
          <p className="max-w-prose text-muted">
            <span className="font-medium text-ink">Leave {guild.name}?</span>{" "}
            {leaveEffects({
              kind: guild.kind,
              isLeader: guild.my_role === "leader",
              members: guild.member_count,
            }).join(" ")}
          </p>
          <div className="mt-3 flex items-center gap-4">
            <button
              type="button"
              onClick={() => void leave()}
              disabled={busy}
              className="rounded-lg border border-line px-3 py-1.5 font-medium text-ink hover:bg-card-2 disabled:opacity-50"
            >
              {busy ? "Leaving…" : "Leave"}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="text-muted underline underline-offset-2 hover:text-ink"
            >
              Cancel
            </button>
            {error && <span role="alert">{error}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
