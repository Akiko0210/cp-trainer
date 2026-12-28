"use client";

import { useState } from "react";
import Select from "@/components/Select";
import { LANGUAGES, problemSlug, type Account, type Language } from "./api";

const EXTENSIONS: Record<string, Language> = {
  cpp: "C++", cc: "C++", cxx: "C++", c: "C", java: "Java", kt: "Kotlin", py: "Python 3",
};
const LAST_LANGUAGE = "kattis-language";
const FOLDED = "kattis-editor-folded";

/** The statement beside the editor, or nearly the full width when it is folded. */
export const SPLIT =
  "grid grid-cols-1 items-start gap-4 lg:grid-cols-2 lg:has-data-folded:grid-cols-[minmax(0,1fr)_auto]";

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows can refuse storage. The draft just won't survive a reload.
  }
}
const asLanguage = (value: unknown) =>
  LANGUAGES.find((l) => l === value) ?? asLanguageDefault();
const asLanguageDefault = () =>
  LANGUAGES.find((l) => l === read(LAST_LANGUAGE)) ?? "C++";

/*
  Write or paste a solution and send it. The draft is kept in this browser, per
  person and problem. Render only on the client, with a key per problem: the
  draft is read once, when it mounts. Folding only hides the editor, so the
  draft, its undo history and a running submission all carry on. Lay it out in a
  SPLIT grid, which gives the statement the room.
*/
export default function CodePanel({
  user,
  url,
  account,
  judging,
  onConnect,
  onSubmit,
  children,
}: {
  user: number;
  url: string;
  account: Account;
  judging: boolean;
  onConnect: () => void;
  /** Rejects with a message to show. */
  onSubmit: (code: string, language: Language) => Promise<void>;
  children?: React.ReactNode;
}) {
  const key = `kattis-draft:${user}:${problemSlug(url)}`;
  const [draft, setDraft] = useState<{ code: string; language: Language }>(() => {
    try {
      const saved = JSON.parse(read(key) ?? "{}");
      return { code: String(saved.code ?? ""), language: asLanguage(saved.language) };
    } catch {
      return { code: "", language: asLanguageDefault() };
    }
  });
  const [folded, setFolded] = useState(() => read(FOLDED) === "1");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  function update(change: Partial<typeof draft>) {
    const next = { ...draft, ...change };
    setDraft(next);
    write(key, JSON.stringify(next));
    if (change.language) write(LAST_LANGUAGE, change.language);
  }

  function fold(next: boolean) {
    setFolded(next);
    write(FOLDED, next ? "1" : "0");
  }

  async function open(file: File | undefined) {
    if (!file) return;
    if (file.size > 131072) return setError("Kattis accepts up to 128 KiB of code.");
    const language = EXTENSIONS[file.name.split(".").pop()?.toLowerCase() ?? ""];
    update({ code: await file.text(), ...(language && { language }) });
    setError("");
  }

  async function submit() {
    setSending(true);
    setError("");
    try {
      await onSubmit(draft.code, draft.language);
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(false);
  }

  const rejected = account.connected && account.status === "Rejected";
  return (
    <section
      aria-label="Your solution"
      data-folded={folded || undefined}
      className={`min-w-0 rounded-(--radius-card) border border-line bg-card text-sm ${
        folded ? "" : "p-4 sm:p-5"
      }`}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        fold(false);
        void open(event.dataTransfer.files[0]);
      }}
    >
      <div className={folded ? "" : "mb-3 flex items-center justify-between gap-3"}>
        <div hidden={folded}>
          <Select
            ariaLabel="Language"
            className="w-36"
            value={draft.language}
            onChange={(value) => update({ language: asLanguage(value) })}
            options={LANGUAGES.map((l) => ({ value: l, label: l }))}
          />
        </div>
        <div className={folded ? "" : "flex items-center gap-4"}>
          <label
            hidden={folded}
            className="cursor-pointer text-xs text-accent-dk underline underline-offset-2 has-focus-visible:outline-2"
          >
            Open a file
            <input
              type="file"
              accept=".cpp,.cc,.cxx,.c,.java,.kt,.py,text/plain"
              className="sr-only"
              onChange={(event) => {
                void open(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </label>
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => fold(!folded)}
            className={
              folded
                ? "w-full rounded-(--radius-card) px-4 py-3 font-medium text-muted hover:bg-card-2 hover:text-ink lg:px-5 lg:py-2.5 lg:[writing-mode:vertical-rl]"
                : "rounded-lg py-1 text-xs font-medium text-muted hover:text-ink"
            }
          >
            {folded ? "Show editor" : "Hide editor"}
          </button>
        </div>
      </div>
      <div hidden={folded}>
        <textarea
          aria-label="Code"
          value={draft.code}
          onChange={(event) => update({ code: event.target.value })}
          placeholder="Write or paste your code, or drop a file here."
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          className="num block min-h-80 w-full resize-y whitespace-pre rounded-xl border border-line bg-page px-3 py-2.5 text-[13px] leading-relaxed text-ink placeholder:text-muted/70"
        />

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          {!account.enabled ? (
            <p className="text-muted">
              Submitting from here isn&apos;t set up on this server.{" "}
              <a className="text-accent-dk underline underline-offset-2" href={url} target="_blank" rel="noreferrer">
                Submit on Kattis ↗
              </a>
            </p>
          ) : !account.connected || rejected ? (
            <>
              <button
                onClick={onConnect}
                className="rounded-xl bg-accent px-5 py-2.5 font-medium text-accent-ink hover:opacity-90"
              >
                {rejected ? "Reconnect Kattis" : "Connect Kattis to submit"}
              </button>
              {rejected && <span className="text-muted">Kattis stopped accepting your key.</span>}
            </>
          ) : (
            <>
              <button
                onClick={() => void submit()}
                disabled={sending || judging || !draft.code.trim()}
                className="rounded-xl bg-accent px-5 py-2.5 font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
              >
                {sending ? "Sending…" : judging ? "Judging…" : "Submit"}
              </button>
              {account.username && (
                <span className="text-xs text-muted">as {account.username} on Kattis</span>
              )}
            </>
          )}
        </div>
        {error && <p role="alert" className="mt-3 rounded-xl bg-card-2 px-3 py-2.5">{error}</p>}
        {children}
      </div>
    </section>
  );
}
