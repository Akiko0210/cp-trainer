"use client";

import { useState } from "react";
import { MISTAKE_TAGS } from "@/lib/taxonomy";

/** "What went wrong?" `target` names the attempt, or the contest and problem. */
export default function TagMistake({
  target,
  onDone,
}: {
  target: { attemptId: number } | { sessionId: number; problemId: number };
  onDone: (tags: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function log() {
    setBusy(true);
    const res = await fetch("/api/mistakes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...target, tags: selected }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) onDone(selected);
    else setFailed(true);
  }

  return (
    <div className="w-full">
      <div className="mb-2 text-[13px] text-muted">What went wrong?</div>
      <div className="flex flex-wrap gap-1.5">
        {MISTAKE_TAGS.map((t) => {
          const on = selected.includes(t.tag);
          return (
            <button
              key={t.tag}
              title={t.hint}
              aria-pressed={on}
              onClick={() =>
                setSelected(on ? selected.filter((s) => s !== t.tag) : [...selected, t.tag])
              }
              className={`rounded-(--radius-chip) border px-2.5 py-1 text-[13px] ${
                on
                  ? "border-accent bg-accent text-accent-ink"
                  : "border-line text-muted hover:border-accent/50 hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          );
        })}
        <button
          onClick={() => void log()}
          disabled={busy || selected.length === 0}
          className="rounded-(--radius-chip) bg-accent px-3 py-1 text-[13px] font-medium text-accent-ink disabled:opacity-40"
        >
          Save
        </button>
        <button
          onClick={() => onDone([])}
          className="rounded-(--radius-chip) px-2.5 py-1 text-[13px] text-muted hover:text-ink"
        >
          Skip
        </button>
      </div>
      {failed && <p role="alert" className="mt-2 text-[13px]">Couldn&apos;t save that. Try again.</p>}
    </div>
  );
}
