import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  getSessionUser,
  localSignInEnabled,
  passwordSignInEnabled,
  safeNext,
} from "@/lib/auth";
import { ProviderIcon } from "@/components/provider-icons";
import { providerConfigured } from "@/lib/oauth";
import PasswordForm from "./PasswordForm";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  state: "That sign-in attempt expired. Try again.",
  cancelled: "Sign-in was cancelled.",
  unconfigured: "That sign-in isn't available here.",
};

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
  const providers = (["github", "google"] as const).filter(providerConfigured);
  const [byPassword, asLocal] = [passwordSignInEnabled(), localSignInEnabled()];
  const query = next ? `?next=${encodeURIComponent(safeNext(next))}` : "";
  const ways = providers.length + (byPassword ? 1 : 0);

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
          club leaderboard possible.
        </p>

        {error && (
          <p role="alert" className="mt-4 text-sm text-wa">
            {ERRORS[error] ?? "Sign-in failed. Try again."}
          </p>
        )}

        {providers.length > 0 && (
          <div className="mt-6 space-y-3">
            {providers.map((p) => (
              <a
                key={p}
                href={`/api/auth/${p === "github" ? "signin" : "google"}${query}`}
                className={
                  "flex items-center justify-center gap-2.5 rounded-xl px-4 py-3 text-[15px] font-medium " +
                  (p === "github"
                    ? "bg-ink text-page transition-opacity hover:opacity-90"
                    : "border border-line hover:bg-card-2")
                }
              >
                <ProviderIcon provider={p} />
                Continue with {p === "github" ? "GitHub" : "Google"}
              </a>
            ))}
          </div>
        )}

        {byPassword && (
          <div className={providers.length > 0 ? "mt-6 border-t border-line pt-5" : "mt-6"}>
            <PasswordForm next={safeNext(next)} others={providers.length > 0} />
          </div>
        )}

        {ways > 1 && (
          <p className="mt-5 text-xs leading-relaxed text-muted">
            Been here before? Sign in the same way as last time. A different way
            starts a new account, unless you connected it in Settings.
          </p>
        )}

        {ways === 0 && (
          <div className="mt-6 rounded-xl border border-line bg-page p-4 text-sm">
            <p className="font-medium">Sign-in needs to be configured</p>
            <p className="mt-2 leading-relaxed text-muted">
              Set up GitHub, Google or passwords as described under Auth in the
              README. For local development, the settings go in{" "}
              <code className="num">.env.local</code>.
            </p>
          </div>
        )}

        {asLocal && (
          <div className="mt-6 space-y-4 border-t border-line pt-5">
            <p className="text-xs text-muted">For testing on this computer</p>
            <form action={`/api/auth/local${query}`} method="post">
              <button
                type="submit"
                className="w-full rounded-xl border border-line px-4 py-3 text-[15px] font-medium hover:bg-card-2"
              >
                Continue as local user
              </button>
            </form>
          </div>
        )}
      </div>

      <p className="mt-4 text-center text-xs text-muted">
        {providers.length > 0 &&
          `From ${providers.length > 1 ? "GitHub or Google" : providers[0] === "github" ? "GitHub" : "Google"} we store only your name, email, picture and account ID. `}
        <Link href="/" className="underline underline-offset-2">
          Back
        </Link>
      </p>
    </div>
  );
}
