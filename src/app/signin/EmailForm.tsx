"use client";

import { useState } from "react";

const INPUT = "mt-1 w-full rounded-xl border border-line bg-page px-3 py-2.5 text-sm";

export default function EmailForm({ next }: { next: string }) {
  const [create, setCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.get("email"), password: form.get("password"), create }),
    }).catch(() => null);
    // A full load, so nothing rendered for a signed-out visitor is reused.
    if (res?.ok) return window.location.assign(next);
    const body = await res?.json().catch(() => null);
    setError(body?.error ?? "Something went wrong. Try again.");
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-xs text-muted">
        Email
        <input name="email" type="email" required autoComplete="username" className={`${INPUT} text-ink`} />
      </label>
      <label className="block text-xs text-muted">
        Password
        <input
          name="password"
          type="password"
          required
          minLength={8}
          maxLength={200}
          autoComplete={create ? "new-password" : "current-password"}
          className={`${INPUT} text-ink`}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-wa">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-xl bg-accent px-4 py-3 text-[15px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
      >
        {create ? "Create account" : "Sign in"}
      </button>
      <button
        type="button"
        onClick={() => {
          setCreate(!create);
          setError(null);
        }}
        className="w-full text-center text-sm text-accent underline underline-offset-2"
      >
        {create ? "I already have an account" : "Create an account"}
      </button>
    </form>
  );
}
