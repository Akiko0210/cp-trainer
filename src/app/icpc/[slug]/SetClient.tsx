"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { HintButton, HintPanel } from "@/components/Hint";
import ConnectDialog from "@/components/kattis/ConnectDialog";
import { WarningIcon } from "@/components/kattis/ConnectKattis";
import { useKattisAccount } from "@/components/kattis/api";
import Select from "@/components/Select";
import { Toasts, useToasts } from "@/components/Toast";
import { Card, Label } from "@/components/ui";
import type { ContestSet, SetProblem } from "@/lib/icpc-queries";
import { ICPC_LEVELS } from "@/lib/taxonomy";
import { letter } from "./Scoreboard";
import TagMistake from "./TagMistake";

/*
  An ICPC set outside a contest: start one, or practice problems one at a time
  with a timer. A running contest replaces this page with ContestRoom.
*/

const editorUrl = (url: string) => "/icpc/kattis?problem=" + encodeURIComponent(url);

const DURATIONS = [
  { label: "5 hours · ICPC standard", value: 5 * 3600 },
  { label: "3 hours", value: 3 * 3600 },
  { label: "2 hours", value: 2 * 3600 },
];

export default function SetClient({
  set,
  problems,
  otherContestRunning,
  children,
}: {
  set: ContestSet;
  problems: SetProblem[];
  otherContestRunning: boolean;
  /** Results of the last contest, shown above the problems. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [duration, setDuration] = useState(DURATIONS[0].value);
  const [busy, setBusy] = useState(false);
  const { toasts, push: showToast } = useToasts();
  const [tagging, setTagging] = useState<{ problem: number; attempt: number } | null>(null);
  const [hinting, setHinting] = useState<number | null>(null);
  // From the warning you only connect. From Start, the contest begins right after.
  const [connecting, setConnecting] = useState<"only" | "start" | null>(null);
  const { account, setAccount } = useKattisAccount();
  const needsKattis =
    !!account?.enabled && (!account.connected || account.status === "Rejected");

  const solvedCount = problems.filter((p) => p.solved).length;
  const working = problems.find((p) => p.attempt_id);

  async function startContest() {
    setBusy(true);
    const res = await fetch("/api/icpc/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setSlug: set.slug, durationS: duration }),
    });
    if (!res.ok) {
      setBusy(false);
      const b = await res.json().catch(() => null);
      return showToast(b?.error ?? "Couldn't start the contest.");
    }
    router.refresh();
  }

  async function work(problem: SetProblem) {
    const res = await fetch("/api/attempts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ problemId: problem.id }),
    });
    if (!res.ok) return showToast("Couldn't start the timer.");
    window.open(editorUrl(problem.url), "_blank", "noopener");
    router.refresh();
  }

  async function finishAttempt(problem: SetProblem, outcome: "ac" | "gave_up") {
    if (!problem.attempt_id) return;
    const res = await fetch(`/api/attempts/${problem.attempt_id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "finish", outcome }),
    });
    if (!res.ok) return showToast("Couldn't record that.");
    showToast(outcome === "ac" ? "Solved — nice." : "Parked.");
    if (outcome === "gave_up")
      setTagging({ problem: problem.id, attempt: problem.attempt_id });
    router.refresh();
  }

  async function toggleSolved(problem: SetProblem) {
    const res = await fetch(`/api/problems/${problem.id}/solved`, {
      method: problem.solved ? "DELETE" : "POST",
    });
    if (!res.ok) {
      const b = await res.json().catch(() => null);
      return showToast(b?.error ?? "Couldn't update that.");
    }
    showToast(problem.solved ? "Unmarked." : "Marked solved.");
    router.refresh();
  }

  return (
    <div>
      {/* header band */}
      <div
        className="mb-4 rounded-(--radius-card) border border-line p-6"
        style={{
          backgroundImage:
            "linear-gradient(color-mix(in oklab, var(--icpc) 12%, transparent), color-mix(in oklab, var(--icpc) 3%, transparent))",
        }}
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
              {[
                ICPC_LEVELS[set.level]?.label ?? set.level,
                set.series,
                set.year,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
            <h1 className="font-display mt-1 text-[26px] font-semibold tracking-tight">
              {set.name}
            </h1>
            <div className="num mt-2 text-sm text-muted">
              {solvedCount}/{problems.length} solved
            </div>
          </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select
                ariaLabel="Contest length"
                className="w-52"
                accent="var(--icpc)"
                value={String(duration)}
                onChange={(v) => setDuration(Number(v))}
                options={DURATIONS.map((d) => ({
                  value: String(d.value),
                  label: d.label,
                }))}
              />
              <button
                onClick={() => (needsKattis ? setConnecting("start") : void startContest())}
                disabled={busy || !account || otherContestRunning}
                title={
                  otherContestRunning
                    ? "Finish the contest you already have running first"
                    : undefined
                }
                className="rounded-xl px-5 py-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: "var(--icpc)" }}
              >
                Start virtual contest
              </button>
            </div>
        </div>
        <p className="mt-4 border-t border-line pt-3 text-sm text-muted">
          Read the problems, submit and see your verdicts here, with ICPC scoring.
          {account?.enabled && !needsKattis && ` You'll submit as ${account.username} on Kattis.`}
          {account && !account.enabled &&
            " Submitting isn't set up on this server, so you'd submit on Kattis and mark your solves here."}
        </p>
        {needsKattis && (
          <p className="mt-2 flex items-start gap-2 text-sm">
            <span className="mt-0.5 text-accent-dk">
              <WarningIcon />
            </span>
            <span>
              A contest needs your Kattis account.{" "}
              <button
                className="font-medium text-accent-dk underline underline-offset-2"
                onClick={() => setConnecting("only")}
              >
                Connect Kattis
              </button>
            </span>
          </p>
        )}
      </div>

      {children}

      <Card>
        <Label>
          Practice one at a time ·{" "}
          <span className="num">{problems.length}</span>
        </Label>
        <ul className="divide-y divide-line">
          {problems.map((p, i) => {
            const isWorking = working?.id === p.id;
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                <span className="num w-5 shrink-0 text-sm text-muted">
                  {letter(i)}
                </span>
                <a
                  href={editorUrl(p.url)}
                  className="min-w-0 grow basis-40 truncate text-sm hover:text-accent"
                >
                  {p.title}
                </a>
                {p.kattis_difficulty != null && (
                  <span
                    className="num shrink-0 text-xs text-muted"
                    title="Kattis difficulty (1–10)"
                  >
                    {p.kattis_difficulty.toFixed(1)}
                  </span>
                )}

                {p.solved ? (
                  <span className="num shrink-0 rounded-md bg-ac-soft px-1.5 py-0.5 text-[11px] font-semibold text-ac">
                    AC
                  </span>
                ) : null}

                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {p.has_hint && (
                    <HintButton
                      title={p.title}
                      open={hinting === p.id}
                      onClick={() => setHinting(hinting === p.id ? null : p.id)}
                    />
                  )}
                  {isWorking ? (
                    <>
                      <button
                        onClick={() => finishAttempt(p, "ac")}
                        className="rounded-lg bg-ac-soft px-3 py-1.5 text-[13px] font-semibold text-ac hover:opacity-85"
                      >
                        Solved
                      </button>
                      <button
                        onClick={() => finishAttempt(p, "gave_up")}
                        className="rounded-lg bg-card-2 px-3 py-1.5 text-[13px] text-muted hover:text-ink"
                      >
                        Park
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => work(p)}
                        disabled={!!working}
                        title={working ? "Finish the problem you're on first" : undefined}
                        className="rounded-lg border border-line px-3 py-1.5 text-[13px] hover:border-accent/50 disabled:opacity-30"
                      >
                        Start timer
                      </button>
                      <button
                        onClick={() => toggleSolved(p)}
                        className="rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted hover:border-accent/50 hover:text-ink"
                      >
                        {p.solved ? "Unmark" : "Mark solved"}
                      </button>
                    </>
                  )}
                </span>

                {hinting === p.id && <HintPanel problemId={p.id} title={p.title} />}

                {tagging?.problem === p.id && (
                  <div className="mt-1 w-full border-t border-line pt-2.5">
                    <TagMistake
                      target={{ attemptId: tagging.attempt }}
                      onDone={(tags) => {
                        setTagging(null);
                        if (tags.length) showToast("Mistake logged");
                      }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-muted">
          Submissions made here count automatically. Solved one on Kattis itself?
          Mark it solved, because CP Trainer can&apos;t see your Kattis profile.
        </p>
      </Card>

      {connecting && (
        <ConnectDialog
          onClose={() => setConnecting(null)}
          onConnected={(connected) => {
            setAccount(connected);
            if (connecting === "start") void startContest();
          }}
        />
      )}
      <Toasts items={toasts} />
    </div>
  );
}
