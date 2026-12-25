"use client";

import { useState, type FormEvent } from "react";
import { Card, Label } from "@/components/ui";
import { GUILD_KINDS } from "@/lib/guild-kind";

export default function GuildDoor() {
  const [busy, setBusy] = useState<"join" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>, kind: "join" | "create") {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(kind);
    setError(null);
    try {
      const res = await fetch("/api/guild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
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
    setBusy(null);
  }

  return (
    <div className="pt-6">
      <h1 className="font-display mb-5 text-[26px] font-semibold tracking-tight">
        Join or create a guild
      </h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <Label>Join with an invite code</Label>
          <form method="post" onSubmit={(event) => void submit(event, "join")} className="flex gap-2">
            <label htmlFor="code" className="sr-only">Invite code</label>
            <input
              id="code"
              name="code"
              placeholder="ABCD2345"
              minLength={4}
              maxLength={12}
              required
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              className="num min-w-0 flex-1 rounded-xl border border-line bg-page px-3 py-2.5 uppercase tracking-[0.18em] placeholder:tracking-normal placeholder:text-muted/60"
            />
            <button
              type="submit"
              disabled={busy !== null}
              className="shrink-0 rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
            >
              {busy === "join" ? "Joining…" : "Join"}
            </button>
          </form>
        </Card>

        <Card>
          <Label>Create a guild</Label>
          <form method="post" onSubmit={(event) => void submit(event, "create")} className="flex flex-col gap-2">
            <label htmlFor="guild-kind" className="text-xs text-muted">Guild type</label>
            <select
              id="guild-kind"
              name="kind"
              defaultValue="club"
              className="rounded-xl border border-line bg-page px-3 py-2.5 text-sm"
            >
              {Object.entries(GUILD_KINDS).map(([kind, label]) => (
                <option value={kind} key={kind}>{label}</option>
              ))}
            </select>
            <label htmlFor="name" className="sr-only">Guild name</label>
            <input
              id="name"
              name="name"
              placeholder="SJSU Competitive Programming"
              minLength={2}
              maxLength={80}
              required
              className="rounded-xl border border-line bg-page px-3 py-2.5 text-sm placeholder:text-muted/60"
            />
            <div className="flex gap-2">
              <label htmlFor="tagline" className="sr-only">Tagline</label>
              <input
                id="tagline"
                name="tagline"
                placeholder="Tagline (optional)"
                maxLength={120}
                className="min-w-0 flex-1 rounded-xl border border-line bg-page px-3 py-2.5 text-sm placeholder:text-muted/60"
              />
              <button
                type="submit"
                disabled={busy !== null}
                className="shrink-0 rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
              >
                {busy === "create" ? "Creating…" : "Create guild"}
              </button>
            </div>
          </form>
        </Card>
      </div>

      {error && <p role="alert" className="mt-4 text-sm text-ink">{error}</p>}
    </div>
  );
}
