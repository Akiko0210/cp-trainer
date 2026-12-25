"use client";

import { useState } from "react";

export default function JoinButton({ code, isMember }: { code: string; isMember: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/guild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (res.ok) {
        window.location.assign("/guild");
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
        {busy ? "Opening…" : isMember ? "Open guild" : "Join guild"}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-ink">
          {error}
        </p>
      )}
    </>
  );
}
