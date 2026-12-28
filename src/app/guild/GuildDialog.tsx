"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { GUILD_KINDS } from "@/lib/guild-kind";
import LinkHandle from "../settings/LinkHandle";

const FIELD =
  "w-full rounded-xl border border-line bg-page px-3 py-2.5 text-sm placeholder:text-muted/60";

const COPY = {
  join: { title: "Join a guild", submit: "Join guild", busy: "Joining…" },
  create: { title: "Create a new guild", submit: "Create guild", busy: "Creating…" },
} as const;

/*
  The join and create forms. A native modal <dialog>, so Escape, the focus trap
  and returning focus to the button that opened it are the browser's job.
  Mounted only while open: closing it discards what was typed. Without a
  Codeforces handle it asks for that first, and linking brings up the form.
*/
export default function GuildDialog({
  kind,
  linked,
  syncsOnLink,
  onClose,
}: {
  kind: "join" | "create";
  linked: boolean;
  syncsOnLink: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copy = COPY[kind];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    firstField.current?.focus();
  }, [linked]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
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
    setBusy(false);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="guild-dialog-title"
      onClose={onClose}
      // mousedown, not click: dragging a text selection out of a field and
      // releasing over the backdrop would otherwise close the dialog.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-(--radius-card) border border-line bg-card p-0 text-ink shadow-xl backdrop:bg-black/60"
    >
      {!linked ? (
        <div className="p-6">
          <h2 id="guild-dialog-title" className="font-display text-lg font-semibold">
            {copy.title}
          </h2>
          <p className="mb-4 mt-2 text-sm text-muted">
            First, link your Codeforces handle. Guilds use it to count your solves.
          </p>
          <LinkHandle syncsOnLink={syncsOnLink} />
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-card-2"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
      <form method="post" onSubmit={(event) => void submit(event)} className="flex flex-col gap-4 p-6">
        <h2 id="guild-dialog-title" className="font-display text-lg font-semibold">
          {copy.title}
        </h2>

        {kind === "join" ? (
          <label className="flex flex-col gap-1.5 text-xs text-muted">
            Invite code
            <input
              ref={firstField}
              name="code"
              placeholder="ABCD2345"
              minLength={4}
              maxLength={12}
              required
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              className={`${FIELD} num uppercase tracking-[0.18em] text-ink placeholder:tracking-normal`}
            />
          </label>
        ) : (
          <>
            <label className="flex flex-col gap-1.5 text-xs text-muted">
              Guild name
              <input
                ref={firstField}
                name="name"
                placeholder="SJSU Competitive Programming"
                minLength={2}
                maxLength={80}
                required
                autoComplete="off"
                className={`${FIELD} text-ink`}
              />
            </label>
            <fieldset>
              <legend className="mb-1.5 text-xs text-muted">Guild type</legend>
              <div className="grid grid-cols-2 gap-2">
                {Object.entries(GUILD_KINDS).map(([value, label]) => (
                  <label
                    key={value}
                    className="cursor-pointer rounded-xl border border-line bg-page px-3 py-2.5 text-center text-sm has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent-dk has-focus-visible:outline-2 has-focus-visible:outline-accent"
                  >
                    <input
                      type="radio"
                      name="kind"
                      value={value}
                      defaultChecked={value === "club"}
                      className="sr-only"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex flex-col gap-1.5 text-xs text-muted">
              Tagline (optional)
              <input name="tagline" maxLength={120} autoComplete="off" className={`${FIELD} text-ink`} />
            </label>
          </>
        )}

        {error && <p role="alert" className="text-sm text-ink">{error}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-card-2"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
          >
            {busy ? copy.busy : copy.submit}
          </button>
        </div>
      </form>
      )}
    </dialog>
  );
}
