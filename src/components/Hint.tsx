"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Hint } from "@/lib/technique-queries";

export function HintButton({
  title,
  open,
  onClick,
}: {
  title: string;
  open: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`${open ? "Hide" : "Show"} hint for ${title}`}
      className="rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted hover:border-accent/50 hover:text-ink"
    >
      {open ? "Hide hint" : "Hint"}
    </button>
  );
}

/*
  A hint in two steps, so nobody sees more than they asked for: the technique
  first, the outline of the solution on a second click.
*/
export function HintPanel({ problemId, title }: { problemId: number; title: string }) {
  const [hint, setHint] = useState<Hint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outline, setOutline] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      const res = await fetch(`/api/problems/${problemId}/hint`).catch(() => null);
      const body = await res?.json().catch(() => null);
      if (gone) return;
      if (res?.ok && body) setHint(body);
      else setError(body?.error ?? "Couldn't load the hint. Close it and try again.");
    })();
    return () => {
      gone = true;
    };
  }, [problemId]);

  return (
    <div
      className="w-full rounded-xl bg-card-2 p-4 text-sm"
      role="region"
      aria-label={`Hint for ${title}`}
      aria-live="polite"
    >
      {!hint ? (
        <span className="text-muted">{error ?? "Loading…"}</span>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted">Think about</span>
            {hint.techniques.map((t) => (
              <Link
                key={t.slug}
                href={`/techniques/${t.slug}`}
                className="rounded-(--radius-chip) border border-line bg-card px-2.5 py-1 text-[13px] hover:border-accent/50"
              >
                {t.name}
              </Link>
            ))}
          </div>
          {outline ? (
            <p className="mt-3 max-w-[70ch] whitespace-pre-line leading-relaxed">{hint.outline}</p>
          ) : (
            <button
              type="button"
              onClick={() => setOutline(true)}
              className="mt-3 text-[13px] text-accent hover:underline"
            >
              Show how to solve it
            </button>
          )}
          <p className="mt-3 text-xs text-muted">
            Written by AI{hint.saw_statement ? "" : " without the full statement"}. It can be wrong
            {hint.confidence === "high" ? "." : ", and it wasn't sure about this one."}
          </p>
        </>
      )}
    </div>
  );
}
