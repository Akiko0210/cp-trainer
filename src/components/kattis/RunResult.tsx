import { VerdictBadge } from "@/components/ui";
import { VERDICTS } from "@/lib/taxonomy";

export type RunView = {
  state?: string;
  verdict?: string | null;
  label?: string | null;
  failed_test_case?: number | null;
  details?: string | null;
  error?: string | null;
  submission_url?: string | null;
};

/** What the judge said about one submission, in words. */
export default function RunResult({ run }: { run: RunView }) {
  const pending = run.state !== "done";
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {pending ? (
          <span className="text-muted motion-safe:animate-pulse">
            {run.state === "judging" ? "Judging…" : "Waiting to be sent…"}
          </span>
        ) : run.verdict ? (
          <>
            <VerdictBadge verdict={run.verdict} />
            <span>
              {VERDICTS[run.verdict]?.label ?? run.label}
              {run.failed_test_case ? ` on test ${run.failed_test_case}` : ""}
            </span>
          </>
        ) : (
          <span>{run.error ?? run.label ?? "No verdict"}</span>
        )}
        {run.submission_url && (
          <a
            href={run.submission_url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-accent-dk hover:underline"
          >
            View on Kattis ↗
          </a>
        )}
      </div>
      {run.details && (
        <pre className="num mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-page p-2.5 text-xs">
          {run.details}
        </pre>
      )}
    </div>
  );
}
