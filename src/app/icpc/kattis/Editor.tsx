"use client";

import { memo, useEffect, useRef, useState } from "react";
import { action, box, field, quiet } from "@/components/bootcamp/Controls";

type Problem = {
  title: string;
  url: string;
  statement: string;
  round?: { title: string; ends: string; now: string };
};
type Result = {
  state?: string;
  error?: string;
  verdict?: string;
  details?: string;
  submission_url?: string;
  failed_test_case?: number;
};
type Account = { status?: string; connected: boolean; enabled: boolean };
async function call<T>(
  action: string,
  values: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch("/api/kattis", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...values }),
  });
  const json = await res.json();
  if (!res.ok) throw Error(json.error ?? "Request failed.");
  return json;
}

type MathEngine = {
  startup: { promise: Promise<void>; defaultReady: () => void };
  config: { options: { menuOptions?: unknown } };
  typesetPromise: (els: Element[]) => Promise<void>;
  typesetClear: (els: Element[]) => void;
  texReset: () => void;
};
let loader: Promise<MathEngine> | undefined;
function loadMath() {
  const win = window as Window & { MathJax?: MathEngine };
  return (loader ??= new Promise<MathEngine>((resolve, reject) => {
    const path = "/mathjax/4.1.3";
    Object.assign(win, {
      MathJax: {
        loader: {
          paths: { mathjax: path, fonts: path + "/fonts" },
          load: ["input/tex", "output/chtml", "ui/safe", "a11y/assistive-mml"],
        },
        tex: {
          inlineMath: [
            ["$", "$"],
            ["\\(", "\\)"],
          ],
          packages: ["base", "ams", "newcommand", "textmacros", "noundefined"],
        },
        output: {
          font: "mathjax-tex",
          displayAlign: "left",
          displayOverflow: "linebreak",
        },
        options: {
          enableAssistiveMml: true,
          safeOptions: {
            allow: {
              URLs: "none",
              classes: "none",
              cssIDs: "none",
              styles: "none",
            },
          },
        },
        startup: {
          typeset: false,
          ready() {
            const mj = win.MathJax!;
            delete mj.config.options.menuOptions;
            mj.startup.defaultReady();
          },
        },
      },
    });
    const script = document.createElement("script");
    script.src = path + "/startup.js";
    script.onload = () => {
      const mj = win.MathJax!;
      mj.startup.promise.then(() => resolve(mj), reject);
    };
    script.onerror = reject;
    document.head.appendChild(script);
  }));
}
const Statement = memo(function Statement({ problem }: { problem: Problem }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current!;
    // The worker allowlists statement markup and strips executable content.
    node.innerHTML = problem.statement;
    for (const sample of node.querySelectorAll("table.sample pre")) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.className = "mb-1 text-xs text-accent-dk";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(sample.textContent ?? "");
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select and copy manually";
        }
      };
      sample.before(copy);
    }
    const expressions = Array.from(
      node.querySelectorAll(".tex2jax_process"),
    ).filter((n) => !n.closest("pre,code"));
    let active = true;
    let engine: MathEngine | undefined;
    if (expressions.length)
      void loadMath()
        .then((mj) => {
          if (active) {
            engine = mj;
            mj.texReset();
            return mj.typesetPromise(expressions);
          }
        })
        .catch(() => {
          if (active)
            node.prepend(
              "Some formulas could not render. Open the original for reference.",
            );
        });
    return () => {
      active = false;
      engine?.typesetClear([node]);
    };
  }, [problem]);
  return (
    <article
      className={box + " min-w-0 overflow-auto leading-relaxed lg:max-h-[75vh]"}
    >
      <a
        href={problem.url}
        target="_blank"
        rel="noreferrer"
        className="font-display text-xl font-semibold"
      >
        {problem.title} ↗
      </a>
      <div
        ref={ref}
        className="[&_p]:my-3 [&_pre]:overflow-auto [&_pre]:bg-page [&_pre]:p-2 [&_h2]:mt-4 [&_h2]:font-semibold [&_h3]:font-semibold [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-line [&_td]:p-2 [&_td]:align-top [&_a]:underline [&_ul]:list-inside [&_ul]:list-disc [&_ol]:list-inside [&_ol]:list-decimal"
      />
    </article>
  );
});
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
    <p className="rounded-xl bg-accent-soft p-3 font-medium">
      {round.title} ·{" "}
      {seconds > 0
        ? Math.floor(seconds / 60) + "m " + (seconds % 60) + "s left"
        : "Upsolving · no contest points"}
    </p>
  );
}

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
  const [code, setCode] = useState("");
  const [account, setAccount] = useState<Account>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [job, setJob] = useState("");
  const [paused, setPaused] = useState(false);
  const storage = "kattis:" + user + ":" + round + ":" + initial;
  async function load(value: string) {
    setBusy(true);
    setMessage("");
    setProblem(undefined);
    try {
      setProblem(await call<Problem>("load", { url: value, round }));
      setResult(undefined);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    void call<Account>("info")
      .then((info) => {
        if (!active) return;
        setAccount(info);
        if (window.location.hash === "#connection")
          document.getElementById("connection")?.setAttribute("open", "");
        const stored = sessionStorage.getItem(storage);
        if (initial) void load(initial);
        if (stored) setJob(stored);
      })
      .catch((e) => {
        if (active) setMessage(e.message);
      });
    return () => {
      active = false;
    };
    // Each navigation opens a separate editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, storage]);
  useEffect(() => {
    if (!job || paused) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    async function check() {
      try {
        const outcome = await call<Result>("status", { job });
        if (!active) return;
        setResult(outcome);
        if (outcome.state === "done") {
          sessionStorage.removeItem(storage);
          setJob("");
          return;
        }
        if (++polls > 120)
          throw Error("Still waiting. Check the judge worker.");
        timer = setTimeout(check, Math.min(5000, 1000 + polls * 300));
      } catch (e) {
        if (active) {
          setMessage((e as Error).message);
          setPaused(true);
        }
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job, paused, storage]);
  async function connect(config?: string) {
    setMessage("");
    setBusy(true);
    try {
      const info = await call<Account>(
        config === undefined ? "disconnect" : "connect",
        { config },
      );
      setAccount({ ...info, enabled: account?.enabled ?? false });
      setMessage(
        info.connected
          ? "Connection saved. Kattis checks it on submission."
          : "Disconnected.",
      );
      return true;
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!problem || job || busy) return;
    const id = crypto.randomUUID();
    setBusy(true);
    setMessage("");
    setResult(undefined);
    try {
      sessionStorage.setItem(storage, id);
      await call("submit", { url: problem.url, round, job: id, code });
      setJob(id);
    } catch (e) {
      setMessage((e as Error).message);
      sessionStorage.removeItem(storage);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 py-6 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">Open Kattis</h1>
        <span className="text-muted">
          {account?.connected
            ? "Connection · " + (account.status ?? "Saved")
            : "Connect to submit"}
        </span>
      </div>
      <details id="connection" className={box}>
        <summary className="cursor-pointer font-medium">
          Kattis connection
        </summary>
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const f = e.currentTarget;
            void connect(String(new FormData(f).get("config"))).then((ok) => {
              if (ok) f.reset();
            });
          }}
        >
          <label>
            Paste your{" "}
            <a
              className="underline"
              href="https://open.kattis.com/download/kattisrc"
              target="_blank"
              rel="noreferrer"
            >
              .kattisrc
            </a>
            <textarea
              required
              maxLength={8192}
              spellCheck={false}
              autoComplete="off"
              className={field + " mt-2 font-mono"}
              name="config"
            />
          </label>
          <p className="text-xs text-muted">
            Only your username and token are saved, encrypted on the worker.
            Replacing or disconnecting cancels queued jobs. Judging jobs may
            finish.
          </p>
          <button className={action} disabled={busy || !account?.enabled}>
            Save connection
          </button>{" "}
          {account?.connected && (
            <button
              type="button"
              className={quiet}
              disabled={busy}
              onClick={() => connect()}
            >
              Disconnect
            </button>
          )}
        </form>
      </details>
      {account && !account.enabled && (
        <p>
          Judging is disabled. Ask the operator to configure the Kattis client
          and encryption key.
        </p>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load(url);
        }}
      >
        <input
          className={field}
          required
          type="url"
          aria-label="Problem URL"
          value={url}
          readOnly={!!round}
          placeholder="https://open.kattis.com/problems/hello"
          onChange={(e) => setUrl(e.target.value)}
        />
        <button className={quiet} disabled={busy || !!job}>
          Load
        </button>
      </form>
      {message && (
        <div role="status" className="rounded-xl bg-accent-soft p-3">
          {message}
        </div>
      )}
      {problem?.round && <EventClock round={problem.round} />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {problem ? (
          <Statement problem={problem} />
        ) : (
          <div className={box}>
            {busy ? "Loading…" : "Load a statement and samples."}{" "}
            {initial.startsWith("https://open.kattis.com/problems/") && (
              <a
                className="underline"
                href={initial}
                target="_blank"
                rel="noreferrer"
              >
                Open original ↗
              </a>
            )}
          </div>
        )}
        <div className={box + " space-y-3"}>
          <label className="block font-semibold">
            C++ solution
            <textarea
              aria-label="C++ solution"
              className={field + " mt-2 min-h-80 font-mono font-normal"}
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button
            className={action}
            disabled={
              busy ||
              !!job ||
              !account?.connected ||
              !account.enabled ||
              !code.trim() ||
              !problem ||
              problem.url !== url.trim().replace(/\/$/, "").split(/[?#]/)[0]
            }
            onClick={submit}
          >
            Submit
          </button>
          <div aria-live="polite" className="space-y-2">
            {job &&
              (paused ? (
                <button
                  className={quiet}
                  onClick={() => {
                    setMessage("");
                    setPaused(false);
                  }}
                >
                  Check status
                </button>
              ) : result?.state === "queued" ? (
                "Queued…"
              ) : (
                "Judging…"
              ))}
            {result?.error && <p>{result.error}</p>}
            {result?.verdict && (
              <strong>
                {result.verdict}
                {result.failed_test_case
                  ? " · test " + result.failed_test_case
                  : ""}
              </strong>
            )}
            {result?.submission_url && (
              <a
                className="block text-accent-dk"
                href={result.submission_url}
                target="_blank"
                rel="noreferrer"
              >
                View submission ↗
              </a>
            )}
            {result?.details && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                {result.details}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
