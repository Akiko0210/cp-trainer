import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  getSessionUser,
  localSignInEnabled,
  oauthConfigured,
  passwordSignInEnabled,
  safeNext,
} from "@/lib/auth";
import EmailForm from "./EmailForm";

export const dynamic = "force-dynamic";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next } = await searchParams;
  // Already signed in: honour the invite link they arrived with.
  if (await getSessionUser()) redirect(safeNext(next));
  // 127.0.0.1 and localhost don't share cookies, so a sign-in started on one and
  // finished on the other fails. Development only: behind a proxy that doesn't
  // forward the host, this would redirect forever.
  const origin = process.env.NODE_ENV === "development" && process.env.PUBLIC_ORIGIN?.trim();
  if (origin && (await headers()).get("host") !== new URL(origin).host) {
    redirect(`${new URL(origin).origin}/signin${next ? `?next=${encodeURIComponent(safeNext(next))}` : ""}`);
  }
  const configured = oauthConfigured();
  const [byEmail, asLocal] = [passwordSignInEnabled(), localSignInEnabled()];
  const query = next ? `?next=${encodeURIComponent(safeNext(next))}` : "";

  return (
    <div className="mx-auto mt-20 max-w-md">
      <div className="rounded-(--radius-card) border border-line bg-card p-8">
        <div className="num mb-5 inline-block rounded-lg bg-accent px-2.5 py-1.5 text-sm font-bold text-accent-ink">
          {"//"}
        </div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">
          Sign in to CP Trainer
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your training data is yours alone. Signing in is what makes a shared
          club leaderboard possible
          {byEmail ? "." : " — and it’s GitHub, so no password ever touches this app."}
        </p>

        {configured ? (
          <a
            href={`/api/auth/signin${query}`}
            className="mt-6 flex items-center justify-center gap-2.5 rounded-xl bg-ink px-4 py-3 text-[15px] font-medium text-page transition-opacity hover:opacity-90"
          >
            <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden>
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.07-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A7.995 7.995 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            Continue with GitHub
          </a>
        ) : (
          <div className="mt-6 rounded-xl border border-line bg-page p-4 text-sm">
            <p className="font-medium">GitHub sign-in needs to be configured</p>
            <p className="mt-2 leading-relaxed text-muted">
              Register an OAuth app at{" "}
              <a
                href="https://github.com/settings/developers"
                target="_blank"
                rel="noreferrer"
                className="text-accent underline underline-offset-2"
              >
                github.com/settings/developers
              </a>{" "}
              with <code className="num text-xs">/api/auth/callback</code> on this
              server&apos;s origin. For local development, put the ID and secret in{" "}
              <code className="num">.env.local</code>.
            </p>
            <pre className="num mt-3 overflow-x-auto rounded-lg bg-card-2 p-3 text-[11px] leading-relaxed">
{`GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...`}
            </pre>
          </div>
        )}

        {(byEmail || asLocal) && (
          <div className="mt-6 space-y-4 border-t border-line pt-5">
            <p className="text-xs text-muted">For testing on this computer</p>
            {byEmail && <EmailForm next={safeNext(next)} />}
            {asLocal && (
              <form action={`/api/auth/local${query}`} method="post">
                <button
                  type="submit"
                  className="w-full rounded-xl border border-line px-4 py-3 text-[15px] font-medium hover:bg-card-2"
                >
                  Continue as local user
                </button>
              </form>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm text-wa">
            {error === "state"
              ? "That sign-in attempt expired. Try again."
              : error === "unconfigured"
                ? "GitHub sign-in isn't configured yet."
                : error}
          </p>
        )}
      </div>

      <p className="mt-4 text-center text-xs text-muted">
        {!byEmail && "Only your GitHub name, avatar and login are stored. "}
        <Link href="/" className="underline underline-offset-2">
          Back
        </Link>
      </p>
    </div>
  );
}
