import { ProviderIcon } from "@/components/provider-icons";
import { passwordSignInEnabled } from "@/lib/auth";
import { one } from "@/lib/db";
import { providerConfigured, type Provider } from "@/lib/oauth";
import PasswordLogin from "./PasswordLogin";

const NAMES: Record<Provider, string> = { github: "GitHub", google: "Google" };

const ERRORS: Record<string, string> = {
  taken: "That account already signs in to a different CP Trainer account.",
  other: "A different account of that kind is already connected.",
  cancelled: "Nothing was connected.",
  unconfigured: "That sign-in isn't available here.",
};

/** The ways into this account. Hidden ones are neither set up here nor connected. */
export default async function SignIns({ userId, error }: { userId: number; error?: string }) {
  const mine = await one<{ github: string | null; google: string | null; username: string | null }>(
    `select u.github_login as github,
            case when u.google_id is not null then 'Connected' end as google,
            p.username
       from users u left join password_logins p on p.user_id = u.id where u.id = $1`,
    [userId],
  );
  const username = mine?.username ?? null;
  const providers = (["github", "google"] as const).filter((p) => providerConfigured(p) || mine?.[p]);

  return (
    <>
      {error && (
        <p role="alert" className="mb-2 text-sm text-wa">
          {ERRORS[error] ?? "Connecting didn't work. Try again."}
        </p>
      )}
      <div className="divide-y divide-line">
        {providers.map((p) => (
          <div key={p} className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium">
                <ProviderIcon provider={p} />
                {NAMES[p]}
              </div>
              <div className="truncate text-xs text-muted">{mine?.[p] ?? "Not connected"}</div>
            </div>
            {!mine?.[p] && (
              <form action={p === "github" ? "/api/auth/signin" : "/api/auth/google"} method="post">
                <button
                  type="submit"
                  aria-label={`Connect ${NAMES[p]}`}
                  className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-card-2"
                >
                  Connect
                </button>
              </form>
            )}
          </div>
        ))}
        {passwordSignInEnabled() && <PasswordLogin username={username} />}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">
        Every way in opens this same account. Add a second one so you can still
        get in if you lose the first.
        {passwordSignInEnabled() && " Passwords can't be reset."}
      </p>
    </>
  );
}
