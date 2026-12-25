"use client";

import { useState } from "react";

/*
  Leaving is a two-step, and says what will happen before it happens: a leader
  hands the guild to its longest-standing member on the way out (see
  leaveGuild), which is worth knowing *before* you click rather than after.
*/
export default function LeaveGuild({
  guildId,
  name,
  isLeader,
  lastMember,
}: {
  guildId: number;
  name: string;
  isLeader: boolean;
  lastMember: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState("");

  async function leave() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/guild?guild=${guildId}`, { method: "DELETE" });
      if (res.ok) {
        window.location.assign("/guild");
        return;
      }
      const body = await res.json().catch(() => null);
      setError(body?.error ?? "Could not leave the guild.");
    } catch {
      setError("Could not leave the guild.");
    }
    setBusy(false);
  }

  if (!confirming) {
    return (
      <button
        onClick={() => setConfirming(true)}
        className="text-xs text-muted underline underline-offset-2 hover:text-ink"
      >
        Leave {name}
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3 text-xs">
      <span className="text-muted">
        Leave {name}?{" "}
        {isLeader && !lastMember && (
          <>Leadership passes to an officer or the longest-standing member.</>
        )}
        {isLeader && lastMember && (
          <>You&apos;re the last member — the guild will be left empty.</>
        )}
      </span>
      <button
        onClick={leave}
        disabled={busy}
        className="rounded-lg border border-line px-3 py-1.5 font-medium text-ink hover:bg-card-2 disabled:opacity-50"
      >
        {busy ? "Leaving…" : "Leave"}
      </button>
      <button
        onClick={() => setConfirming(false)}
        className="text-muted underline underline-offset-2 hover:text-ink"
      >
        Cancel
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
