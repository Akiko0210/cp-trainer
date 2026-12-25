"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { kattis, type Account } from "./api";

const KEY_FILE = "https://open.kattis.com/download/kattisrc";
const QUIET =
  "rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-card-2 disabled:opacity-40";

/*
  Connecting Kattis: why it is needed, where the file is, one place to put it.
  The worker asks Kattis whether the key works before saving it, so closing this
  dialog as "connected" means the next submission will go through.
*/
export default function ConnectDialog({
  onClose,
  onConnected,
  skip,
}: {
  onClose: () => void;
  onConnected: (account: Account) => void;
  /** A way past this step, where the thing behind it works without an account. */
  skip?: { label: string; run: () => void };
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function connect(config: string) {
    if (busy || !config.trim()) return;
    setBusy(true);
    setError("");
    try {
      const account = await kattis<Account>("connect", { config });
      onConnected(account);
      dialogRef.current?.close();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  async function take(file: File | undefined) {
    if (!file || busy) return;
    if (file.size > 8192) return setError("That file is too large to be a Kattis key file.");
    const content = await file.text();
    setText(content);
    void connect(content);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="connect-kattis-title"
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        void take(event.dataTransfer.files[0]);
      }}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-(--radius-card) border border-line bg-card p-0 text-ink shadow-xl backdrop:bg-black/60"
    >
      <form
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void connect(text);
        }}
        className="flex flex-col gap-5 p-6 text-sm"
      >
        <div>
          <h2 id="connect-kattis-title" className="font-display text-lg font-semibold">
            Connect your Kattis account
          </h2>
          <p className="mt-1 text-muted">
            Kattis judges your code, so submissions are sent from your own
            Kattis account. You only do this once.
          </p>
        </div>

        <Step n={1} title="Download your key file">
          <a href={KEY_FILE} target="_blank" rel="noreferrer" className={`${QUIET} inline-block`}>
            Get the file from Kattis ↗
          </a>
          <p className="mt-2 text-xs text-muted">
            Sign in to Kattis if it asks. The file is called .kattisrc.
          </p>
        </Step>

        <Step n={2} title="Add it here">
          <textarea
            aria-label="Contents of your Kattis key file"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={"Drop the file here, or paste what's inside it.\n\n[user]\nusername: …\ntoken: …"}
            rows={5}
            maxLength={8192}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            className="num block w-full rounded-xl border border-line bg-page px-3 py-2.5 text-xs text-ink placeholder:text-muted/70"
          />
          <label className="mt-2 inline-block cursor-pointer text-xs text-accent-dk underline underline-offset-2 has-focus-visible:outline-2">
            Choose the file instead
            <input
              type="file"
              className="sr-only"
              onChange={(event) => {
                void take(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </label>
        </Step>

        {error && (
          <p role="alert" className="rounded-xl bg-card-2 px-3 py-2.5">
            {error}
          </p>
        )}

        <p className="text-xs leading-relaxed text-muted">
          The key lets CP Trainer submit as you. It isn&apos;t your password. It is
          stored encrypted, and you can disconnect in Settings at any time.
        </p>

        <div className="flex flex-wrap justify-end gap-2">
          {skip ? (
            <button
              type="button"
              disabled={busy}
              className={QUIET}
              onClick={() => {
                dialogRef.current?.close();
                skip.run();
              }}
            >
              {skip.label}
            </button>
          ) : (
            <button type="button" className={QUIET} onClick={() => dialogRef.current?.close()}>
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
          >
            {busy ? "Checking with Kattis…" : "Connect"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[1.75rem_1fr] gap-x-2">
      <span
        aria-hidden
        className="num grid size-6 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent-dk"
      >
        {n}
      </span>
      <h3 className="font-medium leading-6">{title}</h3>
      <div className="col-start-2 mt-2">{children}</div>
    </div>
  );
}
