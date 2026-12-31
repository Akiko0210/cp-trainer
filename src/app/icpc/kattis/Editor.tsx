"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import CodePanel, { SPLIT } from "@/components/kattis/CodePanel";
import ConnectDialog from "@/components/kattis/ConnectDialog";
import { KattisWarning } from "@/components/kattis/ConnectKattis";
import RunResult, { type RunView } from "@/components/kattis/RunResult";
import { Statement } from "@/components/kattis/Statement";
import { kattis, useKattisAccount, type Language, type Problem } from "@/components/kattis/api";

const FIELD =
  "block w-full min-w-0 rounded-xl border border-line bg-page px-3 py-2.5 text-sm text-ink";

function EventClock({ round }: { round: NonNullable<Problem["round"]> }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil(
    (Date.parse(round.ends) - Date.parse(round.now) - elapsed) / 1000,
  );
  return (
    <p className="rounded-xl bg-accent-soft p-3 text-sm font-medium">
      {round.title} ·{" "}
      {seconds > 0
        ? Math.floor(seconds / 60) + "m " + (seconds % 60) + "s left"
        : "Upsolving · no contest points"}
    </p>
  );
}

/** Back to the page this one was opened from. A round opens its problems in a new
    tab, with nothing to go back to, so the link then names the place itself. */
function Back({ round }: { round?: number }) {
  const router = useRouter();
  return (
    <Link
      href={round ? `/guild/rounds/${round}` : "/icpc"}
      className="mb-2 inline-block py-1 text-sm font-medium text-muted hover:text-ink"
      onClick={(e) => {
        const { navigation } = window as Window & { navigation?: { canGoBack: boolean } };
        if (!navigation?.canGoBack || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        router.back();
      }}
    >
      <span aria-hidden>← </span>Back
    </Link>
  );
}

type Status = RunView & { verdict?: string; code?: string };

/** One Kattis problem on its own: any URL, or a problem from a Bootcamp round. */
export default function Editor({
  user,
  initial,
  round,
}: {
  user: number;
  initial: string;
  round?: number;
}) {
  const [url, setUrl] = useState(initial);
  const [problem, setProblem] = useState<Problem>();
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(!!initial);
  const [connecting, setConnecting] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const [run, setRun] = useState<RunView>();
  const [paused, setPaused] = useState(false);
  const { account, setAccount } = useKattisAccount();
  // Playing a live round takes a key before the problem, not at the first submission.
  // Submitting checks it again on the worker.
  const [dismissed, setDismissed] = useState(false);
  const locked =
    !!problem?.round &&
    Date.parse(problem.round.ends) > Date.parse(problem.round.now) &&
    !!account?.enabled &&
    (!account.connected || account.status === "Rejected");
  const storage = `kattis:${user}:${round}:${initial}`;

  const load = useCallback(
    (value: string) =>
      kattis<Problem>("load", { url: value, round })
        .then((loaded) => {
          setProblem(loaded);
          setMessage("");
        })
        .catch((e) => setMessage(e.message))
        .finally(() => setLoading(false)),
    [round],
  );

  useEffect(() => {
    if (initial) void load(initial);
    // A submission still being judged when the page was closed.
    const saved = sessionStorage.getItem(storage);
    if (saved) queueMicrotask(() => setJob(saved));
  }, [initial, load, storage]);

  useEffect(() => {
    if (!job || paused) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    async function check() {
      try {
        const { code, verdict, ...status } = await kattis<Status>("status", { job });
        if (!active) return;
        setRun({ ...status, verdict: code, label: verdict });
        if (status.state === "done") {
          sessionStorage.removeItem(storage);
          setJob(null);
          return;
        }
        if (++polls > 120) throw Error("Still waiting for Kattis.");
        timer = setTimeout(check, Math.min(5000, 1000 + polls * 300));
      } catch (e) {
        if (!active) return;
        setMessage((e as Error).message);
        setPaused(true);
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job, paused, storage]);

  async function submit(code: string, language: Language) {
    if (!problem) return;
    const id = crypto.randomUUID();
    sessionStorage.setItem(storage, id);
    try {
      await kattis("submit", { url: problem.url, round, job: id, code, language });
    } catch (e) {
      sessionStorage.removeItem(storage);
      throw e;
    }
    setRun({ state: "queued" });
    setPaused(false);
    setJob(id);
  }

  return (
    <div className="space-y-4 py-6">
      <div>
        <Back round={round} />
        <h1 className="font-display text-[26px] font-semibold tracking-tight">Open Kattis</h1>
      </div>
      {!round && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setLoading(true);
            setProblem(undefined);
            setRun(undefined);
            void load(url);
          }}
        >
          <input
            className={FIELD}
            required
            type="url"
            aria-label="Problem URL"
            value={url}
            placeholder="https://open.kattis.com/problems/hello"
            onChange={(e) => setUrl(e.target.value)}
          />
          <button
            className="rounded-xl border border-line px-4 py-2.5 text-sm font-medium hover:bg-card-2 disabled:opacity-40"
            disabled={loading || !!job}
          >
            {loading ? "Loading…" : "Load"}
          </button>
        </form>
      )}
      {message && (
        <p role="status" className="rounded-xl bg-card-2 p-3 text-sm">
          {message}{" "}
          {paused && (
            <button
              className="underline underline-offset-2"
              onClick={() => {
                setMessage("");
                setPaused(false);
              }}
            >
              Check again
            </button>
          )}
          {!problem && initial.startsWith("https://open.kattis.com/problems/") && (
            <a className="underline underline-offset-2" href={initial} target="_blank" rel="noreferrer">
              Open it on Kattis ↗
            </a>
          )}
        </p>
      )}
      {problem?.round && <EventClock round={problem.round} />}
      {locked && (
        <KattisWarning onConnected={setAccount}>
          This round is judged on Kattis. Connect your account to open{" "}
          {problem.title}.
        </KattisWarning>
      )}
      {problem && account && !locked && (
        <div className={SPLIT}>
          <Statement problem={problem} />
          {/* The statement scrolls with the page, so the editor stays beside it. */}
          <div className="min-w-0 lg:sticky lg:top-24">
            <CodePanel
              key={problem.url}
              user={user}
              url={problem.url}
              account={account}
              judging={!!job}
              onConnect={() => setConnecting(true)}
              onSubmit={submit}
            >
              {run && (
                <div aria-live="polite" className="mt-4 border-t border-line pt-3">
                  <RunResult run={run} />
                </div>
              )}
            </CodePanel>
          </div>
        </div>
      )}
      {(connecting || (locked && !dismissed)) && (
        <ConnectDialog
          onClose={() => {
            setConnecting(false);
            setDismissed(true);
          }}
          onConnected={setAccount}
        />
      )}
    </div>
  );
}
