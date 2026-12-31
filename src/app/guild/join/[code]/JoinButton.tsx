"use client";

import { useState } from "react";

/** Uses an invite, then goes where it leads. `invite` is a guild's code or a team link's. */
export default function JoinButton({
  invite,
  label,
  to = "/guild",
}: {
  invite: { code: string } | { team: string };
  label: string;
  to?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/guild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(invite),
      });
      if (res.ok) {
        window.location.assign(to);
        return;
      }
      const body = await res.json().catch(() => null);
      setError(body?.error ?? "That didn't work.");
    } catch {
      setError("Could not reach CP Trainer.");
    }
    setBusy(false);
  }

  return (
    <>
      <button
        onClick={join}
        disabled={busy}
        className="mt-4 w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
      >
        {busy ? "Opening…" : label}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-ink">
          {error}
        </p>
      )}
    </>
  );
}
