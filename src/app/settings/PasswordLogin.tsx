"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const INPUT = "mt-1 w-full rounded-xl border border-line bg-page px-3 py-2 text-sm text-ink";

/** Add a username and password to this account, or change the password. */
export default function PasswordLogin({ username }: { username: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/password", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(form)),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(body?.error ?? "Something went wrong. Try again.");
    setChanged(!!username);
    setOpen(false);
    router.refresh();
  }

  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Username and password</div>
          <div className="truncate text-xs text-muted" role="status">
            {changed ? "Password changed" : (username ?? "Not added")}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setError(null);
            setChanged(false);
          }}
          className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-card-2"
        >
          {open ? "Cancel" : username ? "Change password" : "Add"}
        </button>
      </div>
      {open && (
        <form onSubmit={submit} className="mt-3 space-y-3">
          {username ? (
            <label className="block text-xs text-muted">
              Current password
              <input name="current" type="password" required maxLength={200} autoComplete="current-password" className={INPUT} />
            </label>
          ) : (
            <label className="block text-xs text-muted">
              Username
              <input
                name="username"
                required
                minLength={3}
                maxLength={20}
                pattern="[A-Za-z0-9_\-]+"
                title="Letters, numbers, - and _"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                className={INPUT}
              />
            </label>
          )}
          <label className="block text-xs text-muted">
            {username ? "New password" : "Password"}
            <input name="password" type="password" required minLength={8} maxLength={200} autoComplete="new-password" className={INPUT} />
          </label>
          {username && (
            <p className="text-xs text-muted">
              This signs you out everywhere else, including the menu bar app.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-wa">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Saving…" : username ? "Change password" : "Add"}
          </button>
        </form>
      )}
    </div>
  );
}
