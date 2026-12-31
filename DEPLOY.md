# Deploying CP Trainer

For a club: one URL your members sign into, a database that
survives restarts, and a worker that keeps everyone's Codeforces mirror fresh.

## What this app needs, and why "free" is a real choice

Three long-lived things:

| | why it can't be serverless |
| --- | --- |
| **web** | the live board holds one Postgres `LISTEN` connection per process and one SSE stream per viewer |
| **worker** | the Codeforces mirror is a loop with a rate-limited queue — CF allows ~1 request / 2s and the queue is what keeps you under it |
| **Postgres** | everything |

No free tier gives you all three. So there are two honest options, and the
difference is not price — it is which compromise you make.

### Option A — one always-free VM (recommended)

**Everything works, unchanged.** Oracle Cloud's Always Free tier includes an
ARM VM (4 cores / 24GB) that does not expire; any $4–6/mo box works the same
way. [`docker-compose.yml`](docker-compose.yml) runs web + worker + Postgres +
Caddy, and Caddy gets you a real certificate automatically.

Cost: $0. Trade: it's a machine you own — you apply updates, and you take the
backups (one cron line, below).

### Option B — Vercel (free) + Neon (free) + GitHub Actions

Zero machines to run, deploys from GitHub on push, and closer to A than it
first looks:

- **Updates stay push — uncut with a worker, blinking every minute without.**
  With the hybrid below, browsers stream straight from the worker (the
  stream-token route hands them a signed URL), so one process holds one LISTEN
  and no platform cuts the connection. Without a worker the same-origin SSE
  route serves instead, and a serverless host caps how long a response may
  stream (60s on Hobby): the connection is cut on the minute and the browser
  reconnects — the client refetches on every reconnect, so nothing that
  happened during the gap is missed. Polling at 20s is only the floor, for a
  host or proxy where no stream works at all.
- **Syncing has to move off the worker's loop, and this is Option B's weak
  point.** The intent was `.github/workflows/sync-codeforces.yml` on a cron,
  running the same pass the loop runs. On this install **that schedule never
  fired once** — see *When the schedule never runs* below before you depend on
  it. What this install actually runs is Option B plus the worker on a ~$5/mo
  Railway service — *The hybrid* below — which restores the loop, the **Sync
  now** button, and the immediate first sync when a member links a handle. The
  workflow remains as a manual dispatch fallback.
- Neon's free database sleeps when idle, so the first visitor after a quiet
  spell waits a few seconds.

The real difference from A is not liveness or sync cadence — both are half
hour — it is that you are depending on three free tiers instead of one
machine.

**Two Neon settings that are not optional here:**

1. `DATABASE_URL` → the **pooled** connection string, for ordinary queries.
2. `DATABASE_URL_UNPOOLED` → the **direct** one. `LISTEN` cannot work through a
   transaction pooler: the connection you registered the listener on gets handed
   to someone else between statements and notifications silently never arrive.
   With this unset on Neon, the board looks connected and never moves.

---

## Option A: the runbook

Everything below is one-time except step 6.

### 1. Register a GitHub OAuth app

<https://github.com/settings/developers> → **New OAuth App**

- Homepage URL: `https://cp.yourdomain.com`
- **Authorization callback URL:** `https://cp.yourdomain.com/api/auth/callback`

Copy the client ID and generate a client secret. Each origin that uses this
client must have its callback registered in the OAuth app settings.

Google and username sign-in are optional: see
[More ways to sign in](#more-ways-to-sign-in).

### 2. Point a domain at the box

An `A` record for `cp.yourdomain.com` → the VM's IP. Caddy needs the DNS to
resolve before it can get a certificate, so do this first and give it a minute.

No domain? A free subdomain from DuckDNS or similar works — it just has to
resolve.

### 3. Get the code onto the VM

```sh
ssh you@your-vm
sudo apt update && sudo apt install -y docker.io docker-compose-plugin git
sudo usermod -aG docker $USER && exec su -l $USER   # so docker needs no sudo
git clone https://github.com/AAyurzana/cp-trainer.git && cd cp-trainer
git checkout guild
```

### 4. Write the secrets

```sh
cp .env.example .env
```

Fill in — generate the two secrets, don't invent them:

```sh
echo "POSTGRES_PASSWORD=$(openssl rand -base64 24)" >> .env
echo "WORKER_TOKEN=$(openssl rand -base64 32)" >> .env
```

Then edit `.env` and set `DOMAIN`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
and `ADMIN_GITHUB_LOGINS=Akiko0210`. Delete the localhost `DATABASE_URL` line —
compose builds the real one from `POSTGRES_PASSWORD`.

`.env` is gitignored. It should never be anywhere but that machine.

### 5. Start it

```sh
docker compose up -d --build
docker compose logs -f web
```

The web container applies the schema before it starts serving, so the first
boot creates every table. If a required variable is missing, the startup check
in `src/instrumentation.ts` logs **which one** — read the container log, not the
page.

Check: `curl https://cp.yourdomain.com/api/health` → `{"ok":true,…}`.

### 6. Seed the content (from your laptop, not the VM)

The topic tree writes itself on the worker's first sync. The full Codeforces
problemset and the ICPC sets are one-off seeds: run them locally against the
production database — open the port temporarily or use an SSH tunnel:

```sh
ssh -L 5433:localhost:5432 you@your-vm     # in one terminal
# in another:
DATABASE_URL='postgresql://cp:PASSWORD@localhost:5433/cp_trainer' pnpm --dir worker exec python seed_cf.py
DATABASE_URL='postgresql://cp:PASSWORD@localhost:5433/cp_trainer' pnpm --dir worker exec python seed_icpc.py
```

The ICPC crawl is polite and takes ~6 minutes.

### Upgrading to multiple guilds

Run `pnpm db:deploy` before starting the updated web app and worker (a
production deploy on Vercel does it for you). The migration moves existing guild memberships with their roles and join dates
into `guild_memberships` and assigns existing guilds the Club type.
Deploy the web app and worker together because the old web app reads the legacy
guild columns. The first visit selects the earliest existing membership, and
members can switch guilds from the guild page.

### 7. Sign in and start the guild

Open the site, sign in, link your Codeforces handle. The first
account is the operator. Create the guild, then share the invite **link** (not
just the code) from the guild page — it survives sign-in, so a member who has
never used the app lands back on the invite after signing in.

Each member: sign in → link their handle → the worker picks them up within 30
minutes.

### 8. Backups

The whole thing is one database. A daily dump, kept a fortnight:

```sh
mkdir -p ~/backups
crontab -e
```

```cron
0 4 * * * cd ~/cp-trainer && docker compose exec -T db pg_dump -U cp cp_trainer | gzip > ~/backups/cp-$(date +\%F).sql.gz && find ~/backups -name 'cp-*.sql.gz' -mtime +14 -delete
```

Restore: `gunzip -c backup.sql.gz | docker compose exec -T db psql -U cp -d cp_trainer`.

Test the restore once, into a scratch database, before you need it.

### Updating

```sh
git pull && docker compose up -d --build
```

Migrations run on boot. The database volume is untouched by a rebuild.

---

## Option B: the runbook (Vercel + Neon + Actions)

About 30 minutes. Three accounts, no card. Do the steps in order — two of them
have a dependency that is easy to miss, and both are called out where they bite.

### 0. The repo has to be on the account you will connect to Vercel

Vercel only offers you repositories from the GitHub account you link it to.
Check which account owns yours:

```sh
gh api user --jq .login          # who the CLI is
git remote -v                    # where pushes go
```

If those disagree with the account you intend to use, fix it before going
further:

```sh
gh auth logout && gh auth login                       # sign in as the right one
gh repo create <you>/cp-trainer --private
git remote set-url origin https://github.com/<you>/cp-trainer.git
git push origin main guild group icpc-practice
```

### 1. Neon

Create a project. **Put it in the region nearest the one Vercel will use** —
both default to US East, and a mismatched pair adds a cross-country round trip
to every query on every page load.

From the dashboard, copy **both** connection strings:

- the **pooled** one — its host contains `-pooler`
- the **direct** one

You need both. They are not interchangeable: `LISTEN` cannot work through a
transaction pooler, so the live leaderboard gets the direct one while everything
else uses the pooled one.

### 2. Schema and seed, from your laptop

Nothing on Vercel runs these — the seeds are one-off worker scripts, and the
schema is applied deliberately rather than on
every boot.

Use the **direct** string here — the host must NOT contain `-pooler`:

```sh
export CPDB='postgresql://user:pass@ep-xxx.us-east-2.aws.neon.tech/neondb?sslmode=require'
```
```sh
DATABASE_URL="$CPDB" pnpm db:deploy
```
```sh
DATABASE_URL="$CPDB" pnpm seed
```
```sh
DATABASE_URL="$CPDB" pnpm seed:icpc
```

`db:deploy` prints the table count when it finishes.

**Give the seeds room and don't kill them.** They are much slower against a
hosted Postgres than a local one, because a round trip is ~86 ms there and
effectively free on a laptop — so anything writing a row at a time pays for
every row. Measured against Neon us-east-2 from a laptop:

| | local Docker | Neon |
| --- | --- | --- |
| `pnpm db:deploy` | instant | instant |
| `pnpm seed` — topics and the CF problemset (~14,000 problems) | seconds | seconds — 4 statements, batched |
| `pnpm seed:icpc` (Kattis, 2s per page) | ~6 min | ~8 min |

The problemset used to be the bulk of this: ~49,000 round trips, about 67 minutes.
`seed_cf.py` now sends the whole problemset in a handful of statements.

They are idempotent, so an interrupted run can simply be run again.

**Do this before anyone signs in.** It is the skeleton every estimate,
recommendation and category page hangs off. And **do not** run
`db/seed-demo-guild.sql` against production — it invents six members on
strangers' Codeforces handles, which is useful on a laptop and confusing in a
club whose roster is meant to be real.

### 3. GitHub OAuth app

**Decide the Vercel project name first**, because the callback URL contains it.
A project named `cp-trainer` is served at `https://cp-trainer.vercel.app`.

Watch for a suffix: if that name is taken across Vercel, you get something like
`cp-trainer-three.vercel.app`, and a callback registered against the name you
*intended* will fail every sign-in with a redirect-URI mismatch. Confirm the
real domain on the project's page before you fill this in.

<https://github.com/settings/developers> → **New OAuth App**

- Application name: anything
- Homepage URL: `https://cp-trainer.vercel.app`
- **Authorization callback URL:** `https://cp-trainer.vercel.app/api/auth/callback`

Copy the client ID, then **Generate a new client secret** and copy that too — it
is shown once.

GitHub supports multiple callback URLs per OAuth app. Sign-in from a Vercel
preview requires its callback to be registered and that instance to send it
as the redirect URI. If the deployed origin changes, update the callback in
GitHub and set `PUBLIC_ORIGIN` to the new origin for that instance.

### 4. Vercel

**Add New → Project → Import** your repository (connect the GitHub account from
step 0). Then, before deploying:

- **Project name**: the one you used in step 3
- **Framework**: Next.js, detected automatically — change nothing
- **Production branch**: `main`
- **Environment variables** — add these to *Production*:

| name | value |
| --- | --- |
| `DATABASE_URL` | Neon **pooled** string |
| `DATABASE_URL_UNPOOLED` | Neon **direct** string |
| `GITHUB_CLIENT_ID` | from step 3 |
| `GITHUB_CLIENT_SECRET` | from step 3 |
| `PUBLIC_ORIGIN` | `https://cp-trainer.vercel.app` |
| `ADMIN_GITHUB_LOGINS` | your GitHub login |

To offer Google or username sign-in too, see
[More ways to sign in](#more-ways-to-sign-in).

There is no `WORKER_URL` and no `WORKER_TOKEN` here on purpose: this deployment
has no worker process, and the app only demands a worker token when a worker is
actually configured.

Then **Deploy**.

### 5. Check it actually came up

```sh
curl https://cp-trainer.vercel.app/api/health
```

Expect `{"ok":true,"db_ms":…}`. `db_ms` above a second or two means Neon was
asleep and has just woken, which is normal for the first request.

If it answers `{"ok":false,"error":"database unreachable"}`, the cause is
almost always missing environment variables — and it will **not** look like it.
Next.js logs a failing instrumentation hook and then serves the app anyway, so
the site comes up, `/signin` renders (it touches no database when you have no
cookie), and only the health check fails. Meanwhile `src/lib/db.ts` has fallen
back to its localhost default and is trying to reach `localhost:5488` from
inside a Vercel function, which is refused in well under a second.

A fast failure is the tell: a genuinely unreachable database takes the full
10-second connection timeout.

Read the real error at **Vercel → your project → Logs**, or with the Vercel MCP
/ CLI. It names every variable that is missing:

> `Missing required environment variable(s) in production: DATABASE_URL,
> GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET`

Then add them (below) and **redeploy** — environment variables only apply to
deployments created after they were set.

### 6. Set up syncing

In the repository: **Settings → Secrets and variables → Actions → New repository
secret**

- Name: `DATABASE_URL`
- Value: the Neon **direct** string

Then **Actions → Sync Codeforces → Run workflow**. It should report
`N ok, 0 failed`.

That is a manual button, and on this install it is the *only* trigger, because
the cron never worked. There is no *Sync now* button in the app either — no
worker process to poke — so Settings says solves appear on a schedule and shows
the sync as **stale** once no run has completed for two hours.

**Before choosing Option B, read the next section.** Unattended syncing is the
whole point of Option B, and it is the part that failed.

### When the schedule never runs

On this install, `schedule` produced **zero** runs across ~30 hours while
`workflow_dispatch` succeeded every time. Everything below was tried; none of it
produced a single scheduled run.

Work through it in this order — the first two are ordinary and do get hit:

1. **Is the repo delivering events at all?** Push a commit and check:

   ```sh
   gh api repos/<repo>/commits/<sha>/check-suites --jq '.check_suites[].app.name'
   ```

   If every connected app appears *except* "GitHub Actions", event delivery is
   dead — no push, PR or cron will ever fire, while **Run workflow** keeps
   working, so nothing looks broken. Fix: **Settings → Actions → General →
   Disable Actions**, save, re-enable. This is real and it did fix pushes here.

2. **Is the cron actually registered?** A schedule lives on the *workflow
   record*, keyed by file path, and is **not** re-read when the file's contents
   change:

   ```sh
   gh api repos/<repo>/actions/workflows --jq '.workflows[] | {name, updated_at}'
   ```

   If `updated_at` still equals `created_at` after you pushed an edit to that
   file, it was never re-indexed — the schedule does not exist no matter how
   correct the YAML is, and CI passing on the same commit proves nothing.
   **Renaming the file** forces a fresh record; editing it does not.

3. **Prove it with a probe rather than waiting.** A workflow with no secrets,
   no checkout and no dependencies on `*/5 * * * *` (GitHub's floor) turns a
   30-minute guess into a 5-minute answer. If the probe never fires, the fault
   is not your workflow.

4. Also ordinary: schedules are best-effort and delayed under load, and GitHub
   disables them in a repo with no pushes for 60 days (it emails first) — over
   a summer break that is exactly how a club tool quietly stops updating.

If all of that is clean and it still never fires, stop: it is not your config.
Both the repo-settings toggle *and* making the repository public were tried here
with no effect, matching an open, unanswered GitHub community report. Move the
sync to a worker that owns its own loop — the hybrid below, or **Option A** —
rather than spending another day on it.

### The hybrid that this install actually runs: worker on Railway

Vercel and Neon stay exactly as Option B left them; a ~$5/mo Railway service
runs `worker/app.py`, whose loop syncs every member every
`SYNC_INTERVAL_MINUTES`. That loop is what the Actions cron was standing in
for. Verified end to end on 2026-08-03: the pass fires on the interval with
nothing external triggering it, and linking a handle syncs immediately.

The repo already carries [`railway.json`](railway.json), which pins the build
to `worker/Dockerfile` and the healthcheck to `/health` — no dashboard build
configuration.

1. **GitHub access.** Railway sees repositories through its GitHub App
   *installation*, not your OAuth login. If its repo picker says "No
   repositories found", fix the grant at github.com/settings/installations →
   Railway → add the repo — and install under the account that owns the repo.
   A grant is by repository *id*: re-creating a repo, or flipping
   private→public, silently orphans the old grant. A half-broken connection
   can still clone once and then never deliver another push, which presents as
   Railway forever building a stale commit; "Redeploy" rebuilds that same
   commit, so use "Deploy latest commit" after fixing the grant.
2. **New service** from the repo. Region: match the database — Neon
   `us-east-2` means **US East**, or every statement pays a cross-country
   round trip (§ the 86 ms lesson).
3. **Variables:** `DATABASE_URL` (either Neon string), `DATABASE_URL_UNPOOLED`
   (the Neon **direct** string — the host *without* `-pooler`), `WORKER_TOKEN`
   (`openssl rand -hex 32` — Vercel gets the identical value),
   `SYNC_INTERVAL_MINUTES=120`, and `PORT=8787` so the app, the healthcheck and
   the domain all agree on one port. The interval prices Neon compute, not
   freshness: the free tier's suspend timeout is a fixed 5 minutes, so every
   pass costs a ~5-minute wake regardless of how little it does — 48
   passes/day was ~1.3 CU-hrs/day of the 100/month allowance finding nothing.
   Anything time-critical bypasses this loop anyway (linking a handle syncs
   immediately, the solve view quick-syncs for verdicts, duels and battles
   poll via `arena.py`). Optional: `ARENA_POLL_SECONDS` (default 2.2)
   is how often it looks while a race is live, about 100 MB an hour of
   incoming data. Codeforces allows one request every 2 seconds, so lower
   values change nothing. `serve.py` binds whatever `PORT` says
   (Railway injects one otherwise) and listens dual-stack (`::`), because
   Railway's healthchecks arrive over IPv6 — an IPv4-only bind reads as
   "service unavailable" from a process that is demonstrably up.
4. **Networking → Generate Domain**, routed to **8787**. Then prove both
   halves from any terminal: `GET /health` answers `{"ok":true}`, and an
   unauthenticated `POST /sync/1` answers **401** — run the second one; a
   worker that answers anything else is publicly triggerable.
5. **Vercel:** set `WORKER_URL=https://<the domain>` (no trailing slash) and
   `WORKER_TOKEN`, then redeploy. The Settings page swaps the schedule notice
   for a live **Sync now** button — that's `workerConfigured()` flipping, and
   the same flip makes a newly linked handle mirror its history immediately.
6. **Never scale above 1 replica.** The Codeforces rate limiter and per-user
   locks live in process memory; two replicas is two rate limiters from one
   address.

The worker also serves the live leaderboard stream: browsers hit its
`/stream` directly with a token the app signs (HMAC over the shared
`WORKER_TOKEN` — mint in `api/guild/stream-token`, verify in
`worker/broadcast.py`), so streams are never cut at 60 seconds, Vercel burns
no invocations holding them, and exactly one LISTEN connection exists no
matter how many tabs are open — torn down half a minute after the last viewer
leaves, so Neon can still scale to zero. The duel inbox (the header bell)
rides this same stream: an event carrying `recipient_id` is delivered only to
the subscriber whose token names that user, so it costs no extra connection
and nothing new to configure. The `first=` hint on `POST /arena/poke` (the
bullet room's *Check now*) wakes a live loop early and polls that player
first; each click buys at most one extra pass, metered by the CF lock.

**Check the live stream actually delivers.** After a deploy, the worker's log
must show `LISTEN verified: a test NOTIFY round-tripped` shortly after the
first viewer connects. `LISTEN standings up` alone proves nothing: a listener
behind Neon's pooler registers, logs "up", and never receives a notification,
so every live surface — the leaderboard, the duel invite, a bullet round —
freezes until a reload while looking perfectly connected. Production ran that
way until the worker was given `DATABASE_URL_UNPOOLED`. The worker now also
rewrites a recognisably pooled Neon URL (`…-pooler.…`) to the direct host
before listening, and logs an ERROR naming the fix if the probe still fails.

The box is stateless — all data is in Neon — so if the service dies, recreate
it from these six steps and nothing is lost. `sync-codeforces.yml` remains as
a manual dispatch for the day the worker is down, and the Settings card shows
**stale** once nothing has completed for two hours; if the worker is down the
stream client falls back to polling on its own.

### 7. Take the install, then open it up

Visit the URL, sign in, and link your Codeforces handle. The
first account is the operator (or whoever `ADMIN_GITHUB_LOGINS` names).

Create the guild, then share the invite **link** rather than the bare code — the
link survives signing in, so a member who has never used the app
lands back on the invite after authorising instead of on a dashboard with no
guild.

Each member: sign in → link their handle → they appear on the boards after the
next scheduled sync (or immediately, with a worker configured). A first sync mirrors the member's whole history inside that
run — a few seconds even for several thousand submissions, because each page is
written in a handful of statements rather than one per row. A run interrupted
part-way through the history re-reads it from the top next time, which is now
cheap; nothing is lost or double-counted either way.

### 8. Menu bar app, if you want it (macOS, optional)

**Settings → Menu bar app → Pair the menu bar app**, then run the two `defaults
write` lines it gives you — they point the app at the deployed URL and give it
its own token. Rebuild with `cd menubar && ./build.sh`.

---

## Shipping changes after the first deploy

Push to `main`; Vercel builds and promotes automatically.

**Migrations run as part of a production deploy.** `vercel.json` makes
`scripts/vercel-build.mjs` the build command: it builds, then applies `db/` to
the database in `DATABASE_URL`, through Neon's direct endpoint. If the build or
a migration fails, the deploy fails and the version already live keeps serving.
Preview builds skip this step, because they share production's `DATABASE_URL`.
The build log shows the database host and each file applied.

`db/schema.sql` runs first and holds the current definition of everything. Each
new file in `db/migrations/` then runs once. A migration contains functions as
they were when it was written, so `schema.sql` runs again after each one, in the
same transaction. A change to a function must therefore be in `schema.sql`: a
version that is only in a migration is replaced straight away.

Three things it does not do:

- **Back up the database.** Before pushing a migration that drops or rewrites
  data, create a Neon branch from the production branch. Leave every
  `DATABASE_URL` as it is: the new branch is only the copy to restore from.
- **Hold back Railway.** The worker deploys from the same push on its own, so it
  can briefly run ahead of the database, and stays ahead if the migration fails.
- **Keep the old site working in between.** The migration lands shortly before
  the new version is promoted. Dropping a column the live version still reads
  breaks it for that moment, so add first and drop in a later release.

To apply migrations by hand, `DATABASE_URL="$CPDB" pnpm db:deploy` still works.

**Rolling back** the app is instant: Vercel → Deployments → the previous one →
**Promote to Production**. Rolling back the *database* is not — Neon keeps a
short restore history, so check what your plan retains before you need it.

### What to watch on the free tiers

| | limit | what it looks like when you hit it |
| --- | --- | --- |
| Neon compute | 100 CU-hrs/mo | the compute is suspended until the next month: every page 500s, the worker's syncs fail. Neon bills awake time (0.25 CU floor, suspend after a fixed 5 idle minutes), not queries — so the spenders are whatever keeps it awake: a background tab holding a live stream (the app parks hidden tabs' streams, except a tab that is *in* a live match), the sync cadence (each pass buys a ~5-minute wake), the menu bar app's poll, and the arena while a race runs — a battle holds the database awake only while matches are in progress, not for its whole scheduled length (the worker sleeps without a connection until the start, the bell or the next queue click), at about 2.2 s of Codeforces polling per matched player per pass: an 8-hour battle that is actually being played all evening is on the order of 2 CU-hrs |
| Neon storage | 0.5 GB | writes start failing; your database is ~31 MB with 6 members, so it is roughly 5–10 MB per active member |
| Neon queries from the inbox | — | one indexed read per signed-in hard page load (the layout seeds the bell) and one per inbox event addressed to you; the seen/read writes are batched into one statement per tick. Nothing polls |
| Neon direct connections | one per open live stream | the board stops updating for late arrivals; only a concern above ~20 people watching at once |
| Actions minutes | 2,000/mo on a private repo, unlimited on a public one | only bites if you get a schedule working at all; billing rounds each run up to a minute |
| Neon idle suspend | — | first visitor after a quiet spell waits a few seconds |

Making the repo public gives unlimited Actions minutes, at the cost of the repo
being public. It does **not** fix a schedule that never fires — that was tried
here, and changed nothing.

---

## More ways to sign in

Members without a GitHub account can use Google or a username. Both are off until
their settings exist, and either works without the other. The GitHub settings stay
required.

**Google**

1. In the [Google Cloud console](https://console.cloud.google.com/), create or
   pick a project and fill in the OAuth consent screen: audience **External**,
   scopes `openid`, `email` and `profile`.
2. **Credentials → Create credentials → OAuth client ID → Web application**, with
   the authorized redirect URI `https://<your origin>/api/auth/google/callback`.
   It must match `PUBLIC_ORIGIN` exactly.
3. Publish the app. While it is in testing, only the test users you list can
   sign in.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then redeploy.

**Username and password**

Set `ENABLE_PASSWORD_SIGNIN=1`, then redeploy. No email is sent or asked for, so
nobody can reset a forgotten password. Tell members to connect Google or GitHub in
Settings, or they lose the account with the password. Turning it off again locks
out anyone who has no other sign-in, but deletes nothing.

---

## Security notes

What is already true of this branch, so you know what you are and aren't
relying on:

- **Sessions can be revoked.** They are opaque random tokens in HTTP-only cookies,
  with the row in Postgres as the source of truth.
- **Passwords are optional and hashed.** With `ENABLE_PASSWORD_SIGNIN=1`,
  `password_logins` holds salted scrypt hashes. Sign-in attempts are limited per
  username and per network address, and new accounts per address. The counts are
  in Postgres (`auth_limits`) with the addresses hashed. The per-address limits
  trust `X-Forwarded-For`, which Vercel and Caddy both overwrite; another proxy
  must do the same. Changing a password signs out every other session.
- **Sign-up says when a username is taken.** It has to. Sign-in gives the same
  answer for a wrong password and an unknown username.
- **The dev-only sign-in cannot exist in production.** `/api/auth/local` is gated
  on `NODE_ENV === "development"` plus `ENABLE_LOCAL_SIGNIN=1`, and requires a
  same-origin POST.
- **The worker is not on the internet.** No published port, and every acting
  endpoint additionally requires `WORKER_TOKEN` — it can re-sync any member's
  history and crawl Kattis, so reaching it must not be the same as being
  allowed to drive it.
- **Postgres is not on the internet.** No published port; only the other
  containers can reach it.
- **Operator actions are separated from membership.** Re-crawling Kattis is
  restricted to `ADMIN_GITHUB_LOGINS`. An operator who signs in another way must
  connect GitHub in Settings.
- **Paired devices are least-privilege.** The menu bar app's token can read
  your streak and nothing else — in particular it cannot mint another token.
  Revoke all of them from Settings.

Rotate a secret by changing it in `.env` and running
`docker compose up -d`. Rotating `WORKER_TOKEN` needs both services restarted
together, which that command does.

## AI problem solver

Optional and off by default. It adds techniques and hints to problems, and it
**costs money** on your Anthropic account. Migration 011 adds its tables and
changes no existing rows. Set these on the **worker** only:

| Variable | What it does |
|---|---|
| `ANTHROPIC_API_KEY` | A key from the [Claude Console](https://platform.claude.com/settings/keys). |
| `SOLVER_BUDGET_USD` | The most it may ever spend, in total and not per month. Raise it to continue. |
| `SOLVER_CONTACT` | An email or URL of yours. Kattis requires bots to say who runs them, so Kattis problems wait until this is set. |
| `SOLVER_MODEL` | Optional. `claude-opus-5-6` by default. Also `claude-opus-5-5`, `claude-sonnet-5-6`, `claude-haiku-5-5`. |

**Start with a budget of 5** and read some hints before raising it. Each request
is capped at $0.24 with the default model at batch prices. The real cost is
usually well below that, but it has not been measured yet. After the first
batches, `uv run python solver.py` in worker/ shows what was solved and spent,
so you can work out the cost per problem.

The worker sends up to 100 problems per sync interval as one batch, and stores
the results on a later pass. Most batches finish within an hour. Problems people
have worked on go first, then contest sets, then the rest. If the API is down,
the worker logs `problem solver pass failed` and tries again later. Sync is not
affected. `uv run python solver.py run` does one pass by hand.

Batches are stored by Anthropic for 29 days, and Opus 5.6 needs an organization
that allows 30-day retention. No member data is sent, only problems. The cap
counts what this worker sends, so set a spend limit in the Console as well.

**Kattis's rules.** Its [terms](https://open.kattis.com/contracts/current/tos)
allow copying a statement only where a license on its page permits it, so only
those statements are sent. The rest go by title. Statements are never stored.
Its `robots.txt` also asks that content not be used to train AI. This does not
train anything, but if you would rather not send statements to a model at all,
leave `SOLVER_CONTACT` unset.

## Bootcamp and Open Kattis

Use a separate worktree, an isolated Postgres database and a dedicated development
GitHub OAuth application. Its callback must match the preview origin plus
`/api/auth/callback`. Keep production credentials out of development.

1. Export the same `DATABASE_URL` for the migration runner, web process and
   Python worker. Set `DATABASE_URL_UNPOOLED` for the live stream. Run
   `pnpm db:deploy` before restarting either service. Migration 009 adds
   the camp tables, score views, membership cleanup, judged job storage and
   submission triggers. It does not import existing manual solves into contests.
   Migration 010 adds the submission language and the view virtual contests are
   scored from. It changes no existing rows. Migration 012 opens marathons and
   5-hour rounds to anyone who submits. Existing registrations are kept, but
   those without a submission disappear from the standings, finished rounds
   included.
2. Seed Codeforces once with `pnpm seed` and, optionally, archived sets with
   `pnpm seed:icpc`. Run a single worker for the database. The existing
   rate limiter covers the arena and periodic imports together. Set
   `WORKER_URL` on Next and the same random `WORKER_TOKEN` on both services.
   Use a private network or TLS for this channel. Never log requests or
   enable body capture on either Kattis endpoint.
3. The statement reader needs a token-protected worker. Judging needs one more
   thing, an encryption key for members' Kattis accounts. The
   [official client](worker/vendor/kattis_cli/README.md) ships with the worker,
   pinned and unmodified. `KATTIS_SUBMIT_PY` is only for overriding it with
   another copy, by absolute path. Generate the key once in worker/ with
   `uv run python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'`.
   Store it as `KATTIS_CREDENTIAL_KEY` in worker secrets separately from backups.
   Do not put that key in the web environment or a committed file. Run
   `uv sync --frozen` in worker/ and start the worker with these variables exported.
   The web image serves the vendored MathJax assets from public/. Rebuild
   both images when upgrading from the multi-guild branch.
4. Check **Settings → Kattis account**: it offers **Connect Kattis** once the
   key is set. Connect your own account, start a set under **ICPC**, submit
   Hello World, verify the verdict against the private Kattis link, test a
   rejection and disconnect. Kattis is asked to accept an account before it is
   saved, so a wrong key fails there and not mid-contest. The adapter injects a fixed
   Open Kattis host and an account configuration on stdin. It runs up to three
   isolated client subprocesses with a five-minute timeout. The app never
   executes submitted code locally. Configure OS resource limits for the worker.
5. Exercise a short sprint with two full teams. Check `camp_attempts`,
   `camp_scores` and the live standings after sync. In a 5-hour round, submit
   from an unregistered full team and check that it appears after the
   submission and not before. Verify a recurring marathon
   creates one successor with 60 rows in `camp_problems`. Watch for
   `Weekly draw failed` if a tag or a difficulty is exhausted, or Codeforces
   couldn't be reached to check the members. The worker retries every hour. Seed
   more problems if they ran out. Standalone web deployments without a running
   worker lack automatic weekly draws and live rounds.
6. Check the round page at `/guild/rounds/<id>` with the corresponding guild
   active. Reload `?view=insights` directly. Verify the ICPC curve ends at the
   team's distinct in-round solve count and that a comparison leaves the
   original line visible. For a marathon, check the three topic totals against
   **Overall** and the round standings. Select **Overall** and verify that all
   60 problems appear. Check that your team appears exactly once per preview,
   including when it ranks below third. Open **Full standings** and check that
   repeated accepts and post-round solves leave its standings unchanged.
   The overview at `/api/guild/bootcamp?guild=<guild-id>`
   omits the problem, run and player details. Request those with `&round=<id>`.
   The web UI skips assignment data with `&assignments=0`. The legacy API
   still supports assignments. No migration or data deletion is required.
7. Verify **League** totals against finished team rounds and check that tied
   teams share a rank. Select a team on desktop and mobile. Check that
   the panel shows the correct total for the selected format, and that a
   recent finish opens that round’s standings. In **Manage**, confirm that
   only leaders see a role action. On a test roster, promote and demote a
   member and verify that their team and registrations stay intact. The roster
   removal API remains available to organizers even though the button is hidden.

**Private pilot limits.** Link ownership is organizer-confirmed. Use a
trusted roster. Kattis source is encrypted until claim and cleared on claim
or cancellation. Each member can have three jobs waiting, one per
problem, and the queue holds 60. Jobs expire after ten minutes queued or six
minutes claimed.
The queue marks interrupted jobs unresolved instead of sending them again.
Confirm ambiguous results with Kattis before resubmitting. Compiler details
are pruned hourly once seven days old while the judge runs. Disconnecting removes the
connection and cancels queued jobs. Existing judged records remain.
For key changes, temporarily supply comma-separated Fernet keys newest first.
Keep the prior keys for reads until all credentials have been replaced or
rotated and old jobs drained. Losing the keys requires reconnecting accounts.
Before disabling the judge, drain or cancel queued work. To roll back, stop
the worker, restore the previous web and worker builds and retain migration
009 until the recorded results and queued data have been reviewed.

### Local verification

Use a freshly migrated local database with a name ending in `_test` for these
checks. Point the preview at the same database. Keep the normal worker stopped
to avoid syncing synthetic handles. The scripts create fixture rows and
short-lived test sessions. Use a disposable database, separate from real data.

```sh
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm test:arena
pnpm test:auth
pnpm test:bootcamp
pnpm test:guild
pnpm test:icpc
pnpm test:techniques
pnpm test:deploy
PYTHONPATH=worker worker/.venv/bin/python -m unittest worker/test_kattis.py worker/test_bootcamp.py worker/test_look.py worker/test_solver.py -v
BOOTCAMP_TEST_ORIGIN=http://127.0.0.1:3368 worker/.venv/bin/python scripts/bootcamp-smoke.py
```

`pnpm test:bootcamp` needs Node 22.15 or later. It covers teams, permissions,
scheduling, scoring, league points, team duels and the API against `DATABASE_URL`.
`pnpm test:icpc` covers virtual contest scoring, the clock and late verdicts
against the same database. Run the suites one after another, since they share it.
`pnpm test:deploy` covers the Vercel build step, including a failed migration, and
checks that a new or upgraded database ends up as `db/schema.sql` defines it.
It creates and drops its own databases on the server in `DATABASE_URL`.
`pnpm test:arena` covers who sees which submissions in a live race.
`worker/test_look.py` covers the shared look at Codeforces: gaps, restarts, pace
and when it uses the database. `worker/test_bootcamp.py` covers who is watched, the weekly draw and Kattis
submission rules.

The smoke test expects a running preview on the stated port. The Kattis
test uses a fixture CLI and no real credentials. Run the arena regression
script on a clean database before the smoke fixtures, since it expects
no other active contests or closing rounds.
