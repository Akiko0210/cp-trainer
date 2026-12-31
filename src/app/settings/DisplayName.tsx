"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { NAME_MAX } from "@/lib/display-name";

/** The name guild members see. */
export default function DisplayName({ name }: { name: string }) {
  const router = useRouter();
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/user", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: value }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(body?.error ?? "Something went wrong. Try again.");
    setValue(body.display_name);
    router.refresh();
  }

  return (
    <form onSubmit={save}>
      <div className="flex gap-2">
        <label htmlFor="display-name" className="sr-only">
          Your name
        </label>
        <input
          id="display-name"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={NAME_MAX}
          autoComplete="nickname"
          className="min-w-0 flex-1 rounded-xl border border-line bg-page px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={busy || !value.trim() || value === name}
          className="rounded-xl bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-wa">
          {error}
        </p>
      )}
      <p className="mt-3 text-xs text-muted">This is what other guild members see.</p>
    </form>
  );
}
