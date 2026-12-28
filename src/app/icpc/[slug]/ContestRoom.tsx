"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import CodePanel from "@/components/kattis/CodePanel";
import ConnectDialog from "@/components/kattis/ConnectDialog";
import RunResult from "@/components/kattis/RunResult";
import { Statement } from "@/components/kattis/Statement";
import {
  kattis,
  useKattisAccount,
  type Language,
  type Problem,
} from "@/components/kattis/api";
import { Card } from "@/components/ui";
import type { Contest, ContestRun, ContestSet, SetProblem } from "@/lib/icpc-queries";
import { fmtDuration } from "@/lib/taxonomy";
import Scoreboard, { letter } from "./Scoreboard";
import { useContest } from "./useContest";

/*
  A virtual contest in progress. One screen: the clock, a tab per problem
  coloured by its verdict, and the scoreboard. A problem tab is the statement
  beside the editor. Everything lives on the server or in the draft store, so a
  reload, or another computer, picks up where this one was.
*/
export default function ContestRoom({
  user,
  set,
  problems,
  initial,
  tab,
}: {
  user: number;
  set: ContestSet;
  problems: SetProblem[];
  initial: Contest;
  tab?: string;
}) {
  const router = useRouter();
  const { contest, answers, refresh, act } = useContest(initial);
  const { account, setAccount } = useKattisAccount();
  const [open, setOpen] = useState(() => {
    if (tab === "board" || tab === "runs") return tab;
    return problems.some((_, i) => letter(i) === tab) ? tab! : letter(0);
  });
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");

  // The results page takes over once the server says the contest is closed.
  useEffect(() => {
    if (contest.over) router.refresh();
  }, [contest.over, router]);

  function show(next: string) {
    setOpen(next);
    setError("");
    window.history.replaceState(null, "", `?p=${next}`);
  }

  async function run(action: string, problemId?: number) {
    setError("");
    await act(action, problemId).catch((e) => setError(e.message));
  }

  const mine = contest.board.find((row) => row.me)!;
  const current = problems.findIndex((_, i) => letter(i) === open);
  const problem = problems[current];

  return (
    <div>
      <div
        className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-(--radius-card) border border-line px-5 py-4"
        style={{ backgroundColor: "var(--icpc-soft)" }}
      >
        <div className="min-w-0">
          <h1 className="font-display truncate text-lg font-semibold tracking-tight">{set.name}</h1>
          <p className="num mt-0.5 text-sm text-muted">
            {mine.solved} solved · {mine.penalty} penalty
            {contest.board.length > 1 && ` · place ${mine.place} of ${contest.board.length}`}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <Clock
            key={answers}
            seconds={contest.duration_s - contest.elapsed_s}
            onBell={() => void refresh()}
          />
          <EndButton onEnd={() => run("end")} />
        </div>
      </div>

      <div role="tablist" aria-label="Contest" className="mb-4 flex flex-wrap gap-1.5">
        {problems.map((p, i) => {
          const cell = mine.cells[p.id];
          const waiting = contest.runs.some((r) => r.problem_id === p.id && r.state !== "done");
          const solved = cell?.minute != null;
          const state = solved ? "solved" : waiting ? "judging" : cell ? "not solved yet" : "not tried";
          return (
            <Tab
              key={p.id}
              selected={open === letter(i)}
              onSelect={() => show(letter(i))}
              label={`Problem ${letter(i)}, ${state}`}
              tone={solved ? "bg-ac-soft text-ac" : cell ? "bg-wa-soft text-wa" : "bg-card text-ink"}
            >
              {letter(i)}
              {waiting && <span className="motion-safe:animate-pulse">…</span>}
            </Tab>
          );
        })}
        <span className="mx-1 w-px self-stretch bg-line" aria-hidden />
        <Tab selected={open === "board"} onSelect={() => show("board")} tone="bg-card text-ink">
          Scoreboard
        </Tab>
        <Tab selected={open === "runs"} onSelect={() => show("runs")} tone="bg-card text-ink">
          Submissions
        </Tab>
      </div>

      {error && <p role="alert" className="mb-4 rounded-xl bg-card-2 px-3 py-2.5 text-sm">{error}</p>}

      {open === "board" && (
        <Card>
          <Scoreboard rows={contest.board} problems={problems} />
        </Card>
      )}
      {open === "runs" && (
        <Card>
          <Runs runs={contest.runs} problems={problems} />
        </Card>
      )}
      {problem && (
        <div key={problem.id} className="grid items-start gap-4 lg:grid-cols-2">
          <ProblemStatement problem={problem} />
          {account ? (
            <CodePanel
              user={user}
              url={problem.url}
              account={account}
              judging={contest.runs.some((r) => r.problem_id === problem.id && r.state !== "done")}
              onConnect={() => setConnecting(true)}
              onSubmit={async (code: string, language: Language) => {
                await kattis("submit", {
                  url: problem.url,
                  job: crypto.randomUUID(),
                  code,
                  language,
                });
                await refresh();
              }}
            >
              <ByHand
                marked={contest.by_hand.includes(problem.id)}
                offer={
                  !(account.enabled && account.connected) && mine.cells[problem.id]?.minute == null
                }
                onChange={(action) => run(action, problem.id)}
              />
              <Runs
                runs={contest.runs.filter((r) => r.problem_id === problem.id)}
                className="mt-4 border-t border-line pt-1"
              />
            </CodePanel>
          ) : (
            <div className="min-h-96 rounded-(--radius-card) border border-line bg-card" />
          )}
        </div>
      )}

      {connecting && (
        <ConnectDialog onClose={() => setConnecting(false)} onConnected={setAccount} />
      )}
    </div>
  );
}

function Tab({
  selected,
  onSelect,
  label,
  tone,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  label?: string;
  tone: string;
  children: React.ReactNode;
}) {
  return (
    <button
      role="tab"
      aria-selected={selected}
      aria-label={label}
      onClick={onSelect}
      className={`num min-w-10 rounded-lg border px-3 py-2 text-sm font-semibold ${tone} ${
        selected ? "border-(--icpc) ring-1 ring-(--icpc)" : "border-line hover:border-(--icpc)"
      }`}
    >
      {children}
    </button>
  );
}

/* Counts down from what the server said is left, so a wrong computer clock
   changes nothing. Remounted, by key, with every answer. */
function Clock({ seconds, onBell }: { seconds: number; onBell: () => void }) {
  const [left, setLeft] = useState(seconds);
  const bell = useRef(onBell);
  useEffect(() => {
    bell.current = onBell;
  });
  useEffect(() => {
    const end = Date.now() + seconds * 1000;
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        // The server's clock decides, and may be a moment behind this one.
        setTimeout(() => bell.current(), 1000);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [seconds]);
  return (
    <div className="text-right">
      <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
        {left > 0 ? "Time left" : "Time is up"}
      </div>
      <div
        role="timer"
        className="num text-[30px] font-bold leading-none tabular-nums"
        style={{ color: "var(--icpc)" }}
      >
        {fmtDuration(left)}
      </div>
    </div>
  );
}

function EndButton({ onEnd }: { onEnd: () => Promise<void> }) {
  const [sure, setSure] = useState(false);
  const quiet =
    "rounded-xl border border-line bg-card px-3 py-2 text-sm hover:border-accent/50";
  if (!sure)
    return (
      <button className={quiet} onClick={() => setSure(true)}>
        End
      </button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      End the contest now?
      <button className={quiet} onClick={() => void onEnd()}>
        Yes, end it
      </button>
      <button className={quiet} onClick={() => setSure(false)}>
        Keep going
      </button>
    </div>
  );
}

const statements = new Map<string, Promise<Problem>>();
function loadStatement(url: string) {
  let loading = statements.get(url);
  if (!loading) {
    loading = kattis<Problem>("load", { url });
    loading.catch(() => statements.delete(url));
    statements.set(url, loading);
  }
  return loading;
}

function ProblemStatement({ problem }: { problem: SetProblem }) {
  const [loaded, setLoaded] = useState<Problem>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    loadStatement(problem.url).then(
      (p) => active && setLoaded(p),
      () => active && setFailed(true),
    );
    return () => {
      active = false;
    };
  }, [problem.url]);
  if (loaded) return <Statement problem={loaded} className="lg:max-h-[78vh]" />;
  return (
    <Card>
      <h2 className="font-display text-xl font-semibold">{problem.title}</h2>
      <p className="mt-3 text-sm text-muted">
        {failed ? (
          <>
            The statement couldn&apos;t be loaded here.{" "}
            <a href={problem.url} target="_blank" rel="noreferrer" className="text-accent-dk underline underline-offset-2">
              Read it on Kattis ↗
            </a>
          </>
        ) : (
          "Loading the statement…"
        )}
      </p>
    </Card>
  );
}

/* For anyone submitting on kattis.com themselves: CP Trainer can't see that. */
function ByHand({
  marked,
  offer,
  onChange,
}: {
  marked: boolean;
  offer: boolean;
  onChange: (action: "solve" | "unsolve") => void;
}) {
  if (!marked && !offer) return null;
  return (
    <p className="mt-3 text-sm text-muted">
      {marked ? "You marked this solved." : "Got it accepted on Kattis itself?"}{" "}
      <button
        className="text-accent-dk underline underline-offset-2"
        onClick={() => onChange(marked ? "unsolve" : "solve")}
      >
        {marked ? "Undo" : "Mark it solved"}
      </button>
    </p>
  );
}

/** Submissions, newest first. Pass `problems` to say which one each was for. */
export function Runs({
  runs,
  problems,
  className = "",
}: {
  runs: ContestRun[];
  problems?: SetProblem[];
  className?: string;
}) {
  if (!runs.length)
    return problems ? <p className="text-sm text-muted">No submissions yet.</p> : null;
  return (
    <ul aria-live="polite" className={`divide-y divide-line text-sm ${className}`}>
      {runs.map((run) => {
        const i = problems?.findIndex((p) => p.id === run.problem_id) ?? -1;
        return (
          <li key={run.id} className="flex items-start gap-3 py-2.5">
            <span className="num w-14 shrink-0 text-xs leading-5 text-muted">
              {fmtDuration(run.at_s)}
            </span>
            {problems && <span className="num w-5 shrink-0 font-semibold">{letter(i)}</span>}
            <RunResult run={run} />
            <span className="shrink-0 text-xs leading-5 text-muted">{run.language}</span>
          </li>
        );
      })}
    </ul>
  );
}
