# CP Trainer

Personal competitive-programming trainer. Mirrors your Codeforces history,
estimates per-topic mastery, tracks the mistakes you keep repeating, and picks
what to solve next — training continuously toward ICPC Regionals.

For the engineering record — what was built, and every problem that had to be
solved to get there, with the measurements — see **[PROJECT.md](PROJECT.md)**.

## Architecture

- **`src/`** — Next.js (App Router) + Tailwind. Reads Postgres directly in
  server components; API routes handle attempts, mistake tags, and poking the
  worker. Never calls the Codeforces API in bulk.
- **`worker/`** — Python (FastAPI). Owns all CF API traffic through one
  backoff-aware rate-limited queue ([cf_api.py](worker/cf_api.py)), the
  passive full-history mirror + attempt reconciliation
  ([sync.py](worker/sync.py)), the ability model
  ([estimator.py](worker/estimator.py)) and mastery assembly
  ([mastery.py](worker/mastery.py)), the topic tree
  ([topics.py](worker/topics.py)), the optional AI problem solver
  ([solver.py](worker/solver.py)), and the CF problemset / Kattis-ICPC seeds. Re-syncs every user on an interval.
- **`db/schema.sql`** — Postgres. The spine: objective `submissions`
  (judge-mirrored) and subjective `attempts`/`mistakes` (user-supplied) are
  separate tables, reconciled by problem + time window. Multi-tenant from day
  one (every table carries `user_id`).

## Run it

Prereqs: Node + pnpm, Python + [uv](https://docs.astral.sh/uv/), Docker (for
Postgres).

```sh
pnpm install
pnpm db          # start Postgres 16 in Docker on :5488 (persistent volume)
pnpm db:schema   # apply db/schema.sql to the Docker Postgres above
pnpm db:migrate  # only for a database created before a schema change; applies
                 # the schema and whatever migrations it has not had yet
                 # (deploying? `DATABASE_URL=… pnpm db:deploy` does the same to
                 #  any database, without needing psql installed)
pnpm seed        # topics + the full CF problemset
pnpm seed:icpc   # ICPC contest sets from open.kattis.com (~6 min, polite crawl)
pnpm dev:all     # worker (:8787) + Next app (:3000) together
```

Then open http://localhost:3000 and link your CF handle. First sync pulls your
entire submission history (CF allows ~1 request / 2s, so big profiles take a
few minutes; the dashboard shows progress).

`pnpm worker` / `pnpm dev` run the two services separately. Config lives in
`.env` (see [.env.example](.env.example)); the defaults match `pnpm db`.

To put this in front of a club, see **[DEPLOY.md](DEPLOY.md)**. Either one
always-on box running [docker-compose.yml](docker-compose.yml) (free on a VM
you own), or the shape this install runs: Vercel + Neon, free, plus the worker
on a ~$5/mo Railway service. The worker is the part that cannot be serverless —
its loop is what syncs on a schedule, it serves the uncut live stream, and it
is why "Sync now" works and a newly linked handle mirrors immediately. The
GitHub Actions cron that was meant to replace it **never fired once**;
DEPLOY.md has the diagnosis and the verified Railway runbook.

## How the numbers work

- **Taxonomy**: 8 canonical ICPC categories (Fundamentals, Data Structures,
  Graphs, DP, Math, Strings, Geometry, Flows & Matchings). Under
  them sits one topic per Codeforces tag; the list lives in
  [topics.py](worker/topics.py). Tags are the only topic source, so a topic
  claims no more precision than its tag has ("DP", not "knapsack"), and
  difficulty comes from a problem's rating rather than from a tier. A problem
  with several tags counts in each of their topics. The worker writes the tree
  the first time it syncs, and converts a database that still holds the older
  usaco.guide tree: area scores stay visible until each member's next sync
  refits them.
- **Estimate** = a fitted ability, not an average. A Codeforces rating is
  *defined* as the level at which you solve a problem 50% of the time, so
  ability is recovered by maximum-a-posteriori fit under the Rasch / 1-PL IRT
  (Elo 400-point) model over every problem you engaged with — successes **and**
  failures. Averaging only your solves is survivorship bias and reads far too
  high. Details and the two corrections that matter are documented at the top
  of [estimator.py](worker/estimator.py):
  - *Selection bias.* You choose what to open and grind practice until it
    falls, so ~90% of your history is solved. CF avoids this by rating problems
    against every round participant, including those who never opened them; we
    reproduce it by counting all problems of every contest entered. Validated:
    took this account's fit from 1921 to 1703 against a true rating of 1595.
  - *Regime.* Contest submissions (`participantType`) are the calibrated case.
    Practice solves get a difficulty discount and less weight (unlimited time,
    editorial available); practice *failures* count fully — couldn't do it with
    unlimited time is a strong ceiling signal.
- **Two levels.** A calibrated global anchor (`users.ability_estimate`) from
  full contest sets, then per-topic fits over engaged problems only, pooled
  toward that anchor so a topic with three observations reads "about your usual
  level" instead of swinging. Never-opened contest problems calibrate the
  absolute level but say nothing about a *topic*, so they're excluded there.
  The measured gap between the two universes (`users.selection_offset`) is
  subtracted from topic estimates to put them on one scale.
- **Score (0–100) is current heat**, not lifetime achievement:
  `level × evidence × freshness` — level compares the topic to your own overall
  ability, evidence scales with recent observation mass (floor 0.3), freshness
  is 1.0 for a month after your last activity and then halves every 90 days.
  100 = on fire right now; a topic idle 200+ days reads single digits no matter
  how strong it once was. The worker stores the factors it actually used in
  `topic_mastery.factors`, and the UI renders those rather than re-deriving the
  formula — every category page shows the factors plus each observation's
  `push` (how far that outcome moved the fit), so the arithmetic is auditable.
- **Attempts** (the timer in Solve) unlock think/debug splits: the judge's own
  timestamps for submissions inside the session window are the source of
  truth; you only ever supply the start time and the mistake tags.
- **Recommendations** = unsolved problems in the target topic, rated just
  above your topic estimate, closest first. With no topic chosen, weak/stale topics (weighted by recent mistake concentration) pick
  the topic.

## Guilds

Create a **Club** or an **ICPC Bootcamp**, then share its eight-character invite
code or invite link. Creating or joining either kind needs a linked Codeforces
handle. Someone without one is asked for it on the spot, and the invite carries on
afterwards. Membership and role belong to the pair of guild and user.
A member can join multiple guilds, and reusing an invite opens the existing
membership. Clubs open on standings. Bootcamps open on team practice.
The club activity links are hidden in Bootcamp. To leave a guild, open it
and select **Leave** at the bottom of its standings: **Standings** in a club,
**League** in a Bootcamp. It says what will happen first.

Use **All guilds** to switch guilds, join one or create one. Every member can
see the code and copy the link with **Invite** at the top right. Only leaders and
officers can replace the code, because that stops the links already shared.
The header, dashboard and live stream follow the current selection:

- **the header chip**, on every page — your rank, your crowns, live
- **every category card** on the dashboard — who holds that area
- **the category page** — the guild's top ten *in that area* beside the header,
  with your own row pinned underneath at its real placement if you're below the
  ten, and how many points you are from the crown
- **`/guild`** — the active club standings or Bootcamp rounds

### ICPC Bootcamp

1. Choose an **ICPC Bootcamp** in Guilds. Under **Teams**, create a team and
   invite up to two teammates, or accept an invitation. A team is one to three
   people. Leaving transfers captaincy by seniority. Each bootcamp has independent
   membership and teams.

   Anyone on a team can invite, in two ways. **From the member list**, for someone in
   the guild without a team: the invitation reserves a seat for a week, and anyone on the
   team can withdraw it. **With a link or QR code**, for anyone: it signs them in,
   asks for a Codeforces handle if they have none, then joins the guild and the team in one
   step, or neither. Someone who stops partway opens the link again and carries on from
   the step they had reached. A link doesn't reserve a seat. It works for seven days, or until the
   team fills up, someone leaves the team, or a teammate replaces it. It stays ended if a
   seat opens later.
2. Leaders and officers use **New round** to schedule training. **Marathons and
   5-hour rounds need no registration.** Any team can start at any point before
   the end, and appears on the leaderboard with its first
   submission, accepted or not. Individual rounds work the same way for any
   member. The clock is the round's, so a late start doesn't reset penalties.
   In a sprint the captain still registers before the start. You choose its number
   of problems and its length.

   Any round drawn from Codeforces can have a **difficulty range**. Problems climb in
   even steps from the lowest difficulty to the highest, rounded to the hundreds
   Codeforces rates in: five problems over 800–1600 are 800, 1000, 1200, 1400 and
   1600, and four are 800, 1100, 1300 and 1600. In a marathon each topic has its own
   climb, and weekly repeats keep the range. Leave both ends blank for a random mix.

   Any round except a marathon can use a real contest instead. **Problem source**
   starts with the random Codeforces draw, the only choice that takes a difficulty
   range. Next come the real contests on Codeforces: the ICPC Asia Pacific
   Championship (APC) and Europe Championship (EUC), whose problem names open on
   Codeforces. They come from the imported Codeforces problems, so one is listed only
   once all its problems are there. One EUC 2025 problem is a harder version than the
   original. The Kattis contests follow by stage: World Finals, Championships,
   Regionals in Europe, Asia and North America, then Qualifiers. Championships, like
   APC and EUC, sit between the regionals and the World Finals; the ones on Kattis are
   all North American. How a team advances differs by region and has changed over the
   years, so the headings give the stage, not a promise of a World Finals place.

   **ICPC team and Individual rounds hide difficulty while they run**, so players judge it
   from the standings, as in a real contest. The server holds back problem ratings until
   the round ends. Codeforces shows tags and the rating on a problem's own page, so names
   open the page with every statement in that contest instead, scrolled to the problem,
   and each problem has its own **Submit** link. APC 2024 and 2025 open plain PDFs, which
   show neither. Nothing stops a player opening the usual page; turning off **Show tags
   for unsolved problems** in Codeforces' settings helps there. Two hints remain: a
   difficulty range is shown with its round, and its problems run from easiest to hardest.
   Sprints and marathons show ratings throughout.

   Publishing first brings every member's Codeforces submissions up to date, so it can
   take a few seconds. In a large guild it may ask you to try again in a minute. If a
   topic or difficulty has too few problems left, the message names it and nothing is
   created.

   Until a round starts, leaders and officers can **Reschedule** it or cancel it.
   Rescheduling moves only the start: the length, problems and sprint registrations
   stay, and later weekly repeats follow the new time.

   Entering any round, Kattis ones included, needs a linked Codeforces handle.
   For Codeforces, submit there. For Kattis, open a problem
   from the round and submit in that editor. Only round-bound jobs score.

   Every round names its judge. **A Kattis round also needs your Kattis account
   connected** ([how](#icpc-practice-kattis)). Until it is, live and upcoming Kattis
   rounds carry a warning with a **Connect Kattis** button, and once the round is live a
   player can't open its problems. Spectators are never asked. A sprint is stricter: the
   captain can't register until every teammate has connected, and the message names who
   hasn't. Only they can add their own key.

   A team can grow during a marathon or 5-hour round. Each player counts from the
   moment they joined the team, up to three players per team per round. Someone who
   leaves still counts for that round, so leaving doesn't free a spot. In a sprint
   the lineup is fixed at registration.

   **Submissions**, above the problem list, shows everything the players in a live
   round send, wrong answers included. Yours appears a few seconds after you submit,
   first as *Received, judging…*. In a marathon this needs someone in the guild to
   have CP Trainer open; if you were the only one, it catches up when you come back.
   Otherwise solves arrive with the regular sync. **Sync submissions** checks at once.
   When Codeforces judges slowly, both keep asking until the result is there.
3. **Rounds** shows your solved count and current rank in each round, and counts
   down to when it starts or ends. Open one to see problems, standings and insights.
   A marathon has three topic cards and an **Overall** card. Overall adds
   the three solve counts and shows all 60 problems when selected. Each
   card lists the top three teams and highlights your team, showing it
   below the leaders when needed. On narrow screens select a card to see
   its leaders. **Full standings** lists every team. Ties share a place
   and are listed by who got there first.
   Only the overall placement earns league points.
   **Standings** uses the league's rows. While a marathon or 5-hour team round
   is live, teams that haven't submitted are listed too, with 0 and no rank.
   Select a team that has submitted to open its insights.
   **Unsolved** excludes later practice solves. **Retry** narrows that list to
   attempted problems. **Teams solved** counts the teams that solved a problem
   during the round, out of those that have submitted anything in it. **Tries**
   counts your team's submissions. Open a result to see each of them.
4. **Insights** starts with your team, or you in an individual round. For spectators,
   the leader is the starting point. Select a competitor to compare, then
   select them again to remove the comparison. In ICPC and individual rounds
   the graph tracks distinct accepted problems from 0:00 to 5:00. Sprints
   use their own length, with first claims scored separately in the standings.
   Drag over the plot or focus it and use the arrow keys to read both totals
   at a given minute. A marathon shows topic totals and weekly placement.
   Each problem counts once for the team, credited to its first solver.
   Post-round practice never changes the graph or the league.
5. **League** ranks teams by points from finished team rounds. Every team is
   listed, with 0 points until it scores. Equal totals share a rank. The crown
   counts wins. Filter by format or select a team to see its points breakdown
   and five most recent finishes. Select a finish to open that round’s
   standings. Close the panel with × or Escape.
   **Members** is the club guild's ability standings, with each person's current
   team shown under their name. It has no filters.
6. **Duels** lets a team challenge another team between rounds. See
   [Team duels](#team-duels).
7. **Manage** lets leaders and officers review the roster and change history.
   Only the leader sees **Make officer** and **Remove officer**. Both actions
   record a reason and leave team membership and registrations unchanged.
   Officers can invite guild members and organize rounds.

| Format | Problems and duration | Ordering |
| --- | --- | --- |
| Sprint | 1–100 problems in 1 minute to 24 hours, 8 in one hour by default | Each problem awards one point to the earliest Accepted across all teams. Equal timestamps use judge submission ID. |
| Marathon | 3 distinct CF tags × 20 distinct problems in 168 hours | Total distinct problems solved by any teammate across all topics. Equal totals share rank. |
| ICPC team | 5 hours, CF draw or a complete contest from Codeforces or Kattis | Most distinct solves, lowest penalty, earliest last solve |
| Individual | Same as ICPC team | Per player, outside the team league |

For ICPC scoring, each solved problem adds elapsed whole minutes plus 20 per
prior eligible rejection. Compile errors, pending results and unsolved problems
add zero. League points for a positive score are **10 / 7 / 5 / 2** for first,
second, third and other places. Ties share the place and award. A submission
seen within two hours of the close counts whenever its result arrives, and the
round says *Ended, judging 2 submissions…* until then. Changed results stop
counting two hours after close. The start is inclusive and the end exclusive.
Use the judge submission time for CF and the database queue receipt for Kattis.
Later solves within seven days count as practice only.

Draws use the local rated Codeforces catalog, skip interactive problems and
anything a guild member has submitted to, solved or not, and prefer previously
unused problems. The worker checks the members first (`refresh_members` in
`worker/sync.py`): one look at the site's last 1,000 submissions covers everyone
synced recently, and the rest are asked about one by one. Without a worker the draw
goes by the last sync. Marathon topics
default to DP, graphs and math. With weekly repeat enabled, the worker draws
the next set when the current week begins. Register again for the new week.
Cancel the upcoming week to stop the series. Codeforces results depend on
mirror freshness. Sprints and five-hour contests are watched by the arena loop
for as long as they run. Marathons are watched only while someone in the guild has
the app open, because a whole week of it would keep the database awake. The regular
sync covers the rest. A public handle alone does not
prove account ownership. Use coach-confirmed rosters for private practice.

### Who holds what

Eight areas, eight holders, ranked on the **per-area Rasch estimate** rather than
the 0–100 heat score. Heat decays when you stop practising, and an area title
should be lost to someone getting better, not to the holder taking a week off.
A card names the holder, the runner-up, and where you sit; when a crown changes
hands the card announces it for a few seconds rather than quietly showing a
different name.

The full boards are three: **Ability** (the calibrated Rasch estimate, optionally
narrowed to one area — the honest "Elo", unfarmable by grinding easy problems
because the fit prices what you fail as well as what you clear), **Streak**, and
**Solved · 30d**.

**Everything is live.** Triggers on `guild_memberships`, `submissions`, `topic_mastery`, `users`,
the arena tables and `notifications` `pg_notify` a `standings` channel with
the guild in the payload; one LISTEN connection fans out to an SSE stream per
viewer (filtered server-side by guild, so a member who joins while you're
watching appears immediately — and an event that also names a `recipient_id`,
the inbox, reaches that one person only, on both fan-outs), and one
client-side stream per tab tells every guild surface to re-fetch. With a
worker configured the stream comes from the worker itself — browsers connect
to it directly with a token the app signs, so no serverless duration cap ever
cuts it and the whole thing costs one database connection; without one, the
web app serves the same stream per Node process. When the order changes, rows **physically travel** from their old rank
to the new one via FLIP, carrying a `▲2` / `▼1` badge for a few seconds, and your
own row gets a ring pulse when you climb. Under `prefers-reduced-motion` rows cut
instead of sliding and the badge holds still; in a background tab the FLIP is
skipped entirely, since `requestAnimationFrame` never fires there and a
half-finished FLIP would leave the list looking shuffled.

Leaving removes that guild membership. When its leader leaves, an officer
takes over first, otherwise the longest-standing member. The next person to
join an empty guild through a valid invite becomes its leader.

### Auth

Sign-in is **GitHub OAuth** — a club tool has no business storing other
people's passwords, and every competitive programmer already has an account.
Guild and team invite links survive it: the target is carried through the OAuth round trip
in a cookie, so someone who wasn't signed in lands back on the invite rather
than on the dashboard.

For local GitHub sign-in, register a development
[GitHub OAuth App](https://github.com/settings/developers) with homepage
`http://localhost:3000` and callback `http://localhost:3000/api/auth/callback`.
Use the port you actually open in the browser. In this worktree's ignored
`.env.local`, set:

```dotenv
PUBLIC_ORIGIN=http://localhost:3000
DATABASE_URL=postgresql://cp:cp@localhost:5488/cp_trainer
DATABASE_URL_UNPOOLED=postgresql://cp:cp@localhost:5488/cp_trainer
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

If GitHub says the redirect URI is not associated with the app, open the
settings for the OAuth app that issued this client ID. Register the exact
callback for the local instance. GitHub lets you add the local callback
alongside an existing callback, so you can keep the same client credentials.
For the demo on port 3307, add `http://localhost:3307/api/auth/callback`.
GitHub treats `localhost` and `127.0.0.1` as different addresses, so
`PUBLIC_ORIGIN` must use the registered one. In `next dev` the sign-in page
moves to `PUBLIC_ORIGIN` when it was opened at another address.

Start the worker with the same local database URLs. The worker reads its
environment separately from Next.js. GitHub still verifies your identity and
returns to the local callback. CP Trainer creates the user and session in the
local database. Guilds start with the invite and membership data in that
database. For a preview without development compilation, use the standalone
build with the same local configuration:

```sh
pnpm build
cp -R .next/static .next/standalone/.next/
cp -R public .next/standalone/
HOSTNAME=127.0.0.1 PORT=3000 node --env-file=.env.local .next/standalone/server.js
```

Two more sign-ins exist for testing, and only in `next dev`. A production build
ignores both settings:

- `ENABLE_LOCAL_SIGNIN=1` shows **Continue as local user**, which needs no
  account. The first GitHub sign-in takes over that user if it has a Codeforces
  handle and is the only one of its kind; the button then starts a new, empty
  user.
- `ENABLE_PASSWORD_SIGNIN=1` adds email and password accounts, for trying the
  app as several people. Any address works, and nothing is emailed. Passwords
  are stored as salted scrypt hashes in `password_logins`, and there is no reset.

The local button submits a form. Visiting a page or opening an invite skips that
action, and guild membership still requires **Join guild**.

Each member links their own Codeforces handle (one handle per member, enforced),
and the worker syncs everyone on its schedule. A handle can be unlinked again
from Settings: the mirrored CF history and topic mastery go with it — they are
that handle's judge record, not the account's — while attempts, mistake tags
and Kattis solves stay. Linking a different handle does the same purge first,
so two people's histories never merge under one account.

To see a populated guild before real members join, apply
[db/seed-demo-guild.sql](db/seed-demo-guild.sql) — six demo members on real
public Codeforces handles chosen near this account's own level, so the champions
grid shows a contest rather than one grandmaster sweeping all eight areas. The
file says how to remove them.

### The arena: duels, custom contests, and the battle arena

Four ways a guild races, all deliberately rating-free — nothing in the arena
writes to mastery or the ability fit, so losing a duel costs pride and only
pride. Duels, contests and battles get a page each (`/guild/duels`,
`/guild/contests`, `/guild/battles`), because a duel form, a contest lobby and
a tournament ladder side by side read as one cluttered control panel rather
than three things you do.

The guild is five tabs under one header: **Standings**, **Champions**,
**Duels**, **Contests**, **Battle arena**. Standings takes the bare `/guild`
URL — it is the question people open a guild to answer. They live in a route
group, so the header and tabs wrap all five without adding a path segment, and
invite previews (`/guild/join/[code]`) and guild management (`/guild/manage`)
have their own pages. `/guild/manage` lists every guild you belong to; picking
one makes it active, and **Join a guild** and **Create new guild** open their
forms in a pop-up.

The club tabs answer a click from the browser. Each page and its data load ahead
once the guild is open, a tab you return to shows its last copy
(`src/lib/guild-cache.ts`), and every visit loads a new one behind it. So a
status can be out of date for a moment; the server still checks every action.
The copies are per guild and last until the page reloads, which switching guilds does.

A challenge finds you wherever you are. Every duel transition — sent,
accepted, declined, withdrawn, expired, finished — writes a row to a
per-person **inbox** (a trigger on `duels` or `team_duels`, so the app, the worker and the
sweep all produce it without knowing), and that row is what the **bell** in
the header counts and lists, what pops up **top right** on whatever page you
are on, and what is waiting when you next sign in: a challenge still inside
its five minutes pops with its clock and *Accept / Decline* right there. The
inbox rides the same live stream as everything else (an event carrying
`recipient_id` reaches that one person and nobody else), so it adds no
connections and no polling — and it inherits the stream's one limit: a tab
hidden for over a minute has parked its stream and learns of a challenge
when it comes back. A challenge sent while you were away therefore usually
arrives already expired, and says so, with a *Challenge back* link; the
five-minute clock stays short on purpose, because a pending challenge holds
the challenger out of every other race. Round-by-round events in a bullet
duel are not inbox rows — they belong to the room, below.

A **duel** is a challenge to one guildmate: the invitation holds for five
minutes. *Classic*: accepting it starts a 45-minute race on one random
problem — rated near the pair's average, drawn from the mirrored CF
problemset, and untouched by either player (any past submission counts as
touched; a problem half-solved last month is a head start). First accepted
solution wins, on the judge's own clock. *Bullet*: the challenger picks a
clock (5–30 min), where the ladder starts (800–2400) and how steeply it
climbs (+50/+100/+200 a round). Both get the same problem; the first AC takes
the round and scores **the problem's rating in points** — the other side gets
nothing — and the next, harder problem opens at once (round *k* is drawn at
start + step·(k−1), never one either player has touched or one this duel
already used). Most points at the bell wins; equal is a draw. Conceding hands
it over regardless of the score.

#### Team duels

In an ICPC Bootcamp a team can challenge another active team, in the same two
modes and with the same rules as a duel. Teams of different sizes can play, three
against one included.

- **Any member acts for the team:** they can challenge, accept, decline, withdraw
  or concede. The other team has **24 hours** to answer.
- **Any member's solve counts**, at the time Codeforces received it. Marking a
  problem as solved here doesn't. Problems come from Codeforces, because Kattis
  difficulties are too unreliable, and nobody on either team has submitted to them.
- **The players are saved when it starts.** Someone who leaves the team still
  counts, and someone who joins later doesn't.
- **Nothing blocks a team duel, and it blocks nothing.** It can overlap with duels,
  battles, contests, rounds and other team duels. Only an identical challenge that
  is still waiting can't be sent twice.
- **Results are for fun.** They don't touch the league or mastery.

Each one is a versus card with the teams' **head-to-head record**: wins for each
side, draws and who won last, counted from their finished team duels. A live duel
is visible only to its players. Results are visible to the whole Bootcamp.

A classic team duel is stored as a ladder with one round, so both modes share
the same settling as every other race (see **When judging is slow** below).

A **guild contest** is the same idea for the whole roster: anyone opens a
lobby naming a problem count, a rating band and a duration; members join; the
creator starts it, which is when the problems are chosen — against the final
field, so nobody has seen theirs. The board ranks by solves, ties broken by
summed solve time, with no wrong-answer penalty: a fun contest that punishes
trying is neither.

A **battle** is a scheduled tournament. Anyone hosts one — a name, a start
time, how long it runs (30 min–8 h), how many may join (2–64), what tier 1
plays at (800–3000) and the step between tiers (+100/+200/+300) — and the host
plays like everyone else, with no more power than *cancel before the start*
(or *start now*). Joining closes when it starts; fewer than two people means
it never does. Everyone begins at tier 1, queued in join order. You are only
ever paired with someone in **your own tier**: consecutive queued players
become a match, the odd one out waits. A match is one problem at the tier's
rating that neither of you has touched and no other match in this battle has
used, on a 30-minute clock. First AC climbs a tier; the other side stays; a
tie on the clock keeps both; nobody ever drops. After a match you queue again
by hand. **Alone at the bottom tier you are out**: nobody below can ever climb
to you, so nobody can ever be paired with you — you become a spectator, and
the rule cascades (removing the loner can leave the next tier's loner in the
same position). The last player standing ends it early; otherwise the bell
rings at the set duration, no new matches are made, the ones running finish,
and the top of the ladder is champion. Spectators see the ladder and the feed
live but a match's problem only once that match ends; afterwards everyone's
record — who they beat, who beat them, on which problem, in how long — is on
the room's page.

**Live report.** Both modes are only fun if you find out *now* that the other
side solved it, that a new problem is up, that your match is ready, that
you've climbed or been knocked out. Every room carries a feed of exactly
those facts (derived from the refetched state, so a reload shows the same
history everyone else saw), the ones about you arrive as toasts, and — while
you are *away*, meaning the tab is hidden **or the window is unfocused**,
because the real setup is Codeforces in the window beside this one — as a
notification, a short chime and a flashed title. Those need browser
permission, which is asked for in the click that accepts or sends a
challenge; once granted they are **on by default** for anyone in a race, and
the *Alerts* toggle in the room or the bell turns them off. A bullet room
also refetches the instant an event about its own duel lands (skipping the
usual coalescing), and carries a **Check now** button that sends the worker's
next look at once. A
participant's tab keeps the live stream open while hidden for as long as
they are in a match or the queue; spectators' tabs park as usual.

**Submissions.** The players in a live duel, contest or match also see every
submission each of them makes on its problems: *Received, judging…* first, then
the verdict. It answers "did mine register?", and it shows how close the other
side is. Wrong answers update the page but never send a notification.

**When judging is slow.** Codeforces usually answers in seconds, but sometimes
takes the better part of an hour. So a race isn't decided while a submission
sent in time could still change it, with no limit on the wait:

- **Duels, team duels and battle matches** stay open after the clock with *Time's
  up, judging the last submission…*. They also wait 15 seconds for submissions
  that are still on their way to us.
- **The earlier solution wins**, even if the later one got its result first.
- **Nobody is held up.** A duel that is only waiting doesn't stop either player
  from starting another. In a battle the two stay in their match, because the
  winner climbs, so the host can **End the wait**: an accepted solution wins,
  otherwise it's a tie.
- **Contests** end on time, and name a winner once every result is in.
- A submission that disappears from Codeforces, or whose player unlinks their
  account, is no longer waited for.

The rule is two views in the schema, `race_evidence` and `race_winners`, applied
by `arena_settle()`.

Solving happens on Codeforces as usual. Detection is the worker's arena loop
([worker/arena.py](worker/arena.py)): while something is live it asks Codeforces
one question every 2.2 seconds, the last 1,000 submissions on the whole site, and
picks the players out of the answer. One question covers everybody, so a race
with 500 people is checked as often as a duel. New submissions and changed
verdicts go into the ordinary mirror, and winners are settled in SQL — first AC
on the judge's clock, tie-broken by submission id, never by when it was noticed.
The regular sync shares the same rate-limited queue and the two take turns, so
during a race a look goes out every 4.4 s while the sync runs, and the sync takes
about twice as long. If the list doesn't reach back to the last look (a restart,
or a contest so big that 1,000 submissions went by), the racers are each asked
about once, directly. A minute after the last clock, if results are all that is
missing, it asks only about once a minute per person, and after a day leaves that
to the regular sync. The loop is *dormant unless something is live* — the app
pokes it when a race starts, when a battle is scheduled or someone queues; it
sleeps until the next start, bell or poke, and holds no database connection
even between looks; it parks itself when nothing needs it — because an always-on
poll would keep a scale-to-zero database awake around the clock for a feature nobody is
using at 4am. Every clock-driven transition (expiry, timeout, the bell, the
knockout) lives in one SQL function, `arena_sweep`, that the app also runs
lazily before each arena request, so a dead worker degrades to *slow*, never
to *stuck*. The matchmaker runs only in the worker: one process, one pairing.
No worker, no arena: the UI says so rather than offering a race nobody can
win.

## Streak, and the menu bar readout

The dashboard opens with the streak because the motivating moment isn't "you
have a streak" — it's "your streak is alive and today is still open". Three
states: **on fire** (today logged), **at risk** (alive, today still open — the
one time the UI actively nags), and **cold**. A day counts if you made a
Codeforces submission *or* ran a timed attempt, so ICPC work counts too.

It's a slim band, not a hero. The streak is a *status* and Mastery is the
page's subject; a status worth a fifth of the viewport pushes the thing you
came for below the fold. Same three states, one row
([StreakBar.tsx](src/components/StreakBar.tsx)).

The same three states sit in the site header on every page, as a chip: the
streak gradient when today is logged, an outlined pulsing flame and `4!` when
it's alive but today is still open, a quiet `0` when there's nothing to lose.
It links to /solve, because from any page that isn't the dashboard the useful
answer to seeing `4!` is to go and solve something.

`menubar/` is the same readout outside the browser — a standalone macOS menu
bar app, plain AppKit, no SwiftBar or xbar needed:

```sh
cd menubar && ./build.sh && open CPStreak.app
```

It polls [`/api/streak`](src/app/api/streak/route.ts) and shows a **filled
flame + count** when today is logged, a **hollow flame + `5!`** when the streak
is alive but today isn't, and a **dash** when the trainer isn't reachable (never
a false zero). The dropdown has the streak, your best, the next milestone, a
14-day strip, and shortcuts to solve or open the dashboard. To start it
automatically: System Settings → General → Login Items → add `CPStreak.app`.

**It has to be paired.** The app is not a browser and can hold no cookie, so
since sign-in became a requirement it authenticates with a token of its own:
**Settings → Menu bar app → Pair the menu bar app**, then run the two lines it
prints. Unpaired, it shows a **key** rather than a flame, which is the honest
answer — it can reach the trainer but isn't allowed to read anything.

```sh
defaults write local.cptrainer.streak baseURL https://your-deployment
defaults write local.cptrainer.streak deviceToken <token from Settings>
```

The token is an ordinary session row: it expires on its own, and pairing again
replaces it.

## Upcoming contests

The worker mirrors each judge's contest calendar into a global
`upcoming_contests` table (one fetch per source every
`CONTEST_REFRESH_MINUTES`, default 6 hours — see
[contests.py](worker/contests.py)); the app reads that table, never a judge,
and caches that read for five minutes — the calendar is the same for everyone
and changes on the worker's schedule, so the dashboard doesn't pay a query
per load for it.

Two surfaces, one mirror. The **dashboard card** is the next five rounds in
*your* timezone with a live countdown; **`/contests`** is the whole calendar,
grouped by day (Today / Tomorrow / weekday) and filtered by judge and by how
far ahead you care to look. Each row carries its judge's mark rather than
repeating the platform's name in the text.

Those marks are not the judges' brand colours, on purpose: Codeforces red,
LeetCode orange and HackerRank green would collide head-on with the one colour
rule this app has — green/red/amber mean AC/WA/TLE and nothing else — and a red
badge beside a red verdict badge reads as a verdict. Each judge gets the
nearest hue from the category palette instead.

Sources follow the same rule that keeps this app from scraping Kattis — use
what each site permits:

- **Codeforces** — the official API, through the shared rate-limited queue.
- **AtCoder** — no contests API exists, but its robots.txt allows
  `/contests/`, so the schedule table is read from the page itself (regex, the
  same way the Kattis archive crawl reads pages).
- **CodeChef** — the JSON endpoint its own frontend uses; `/api` is not
  disallowed by their robots.txt.
- **Everything else via [clist.by](https://clist.by)**, opt-in: set
  `CLIST_USERNAME` + `CLIST_API_KEY` (free account → API key), and optionally
  `CLIST_RESOURCES` (comma-separated hosts, default
  `leetcode.com,usaco.org`). This is how LeetCode arrives — its robots.txt
  forbids `/graphql`, `/api/` and `/*/api`, and its pages answer 403 to
  anything that isn't a browser, so there is no direct route to take. Hosts
  already covered natively are filtered out so nothing appears twice.
  **Without these two variables set, no LeetCode contests appear at all** —
  the worker logs one line per refresh saying so.

Each judge is shown with its own logo, drawn as a vector rather than
hotlinked, so no page load sends the viewer's IP out to four judges. The
colours are sampled from each judge's real favicon; AtCoder's crowned crest is
reduced to its shield and monogram, because nothing else in it survives 20px.

Each source replaces only its own rows on refresh, so a rescheduled round
moves, a cancelled one disappears, and one judge's outage never blanks the
others.

**Remind me** turns on a browser notification 15 minutes before each round. It
is a plain Web Notification scheduled in the tab, so it only fires while a
trainer tab is open — the honest constraint, accepted on purpose: real push
would need a service worker, a push service, and server-side device rows, all
to duplicate what codeforces.com's own calendar subscription already does. The
case this covers is the one that actually happens: you are grinding in one tab
and would otherwise miss the round starting. Each reminder fires once (recorded
per contest in `localStorage`), and it is scheduled from the *unfiltered* list —
the filter on `/contests` is a view of the board, not a decision about which
rounds you get told about.

Kattis has no contest feed (no API) — the same reason its solves can't be
mirrored — so it is the one judge the calendar can't carry.

## ICPC practice (Kattis)

78 real contest sets — World Finals, regionals, qualifiers — from
open.kattis.com, each with exactly the problems of the real contest.

[seed_icpc.py](worker/seed_icpc.py) ingests 165 (the crawl finds 171 sources; six
are Code Jam and similar, dropped by [icpc_taxonomy.py](worker/icpc_taxonomy.py)).
The other 87 are hidden: Kattis lists only part of some contests, merges others
into one set, and some are practice sessions or have no public problem list to
compare with. The confirmed names are the `offered_sets` view in
[schema.sql](db/schema.sql), so a newly crawled set stays hidden until it is added
there. A hidden set stays in the database, and past sessions on it still open.

**Virtual contest.** Open a set and start it: five hours by default, one clock,
problems lettered A, B, C. The statement sits beside the editor, submissions go
to Kattis from your own account, and the verdict comes back to the same page.
**Hide editor** folds the code away to give the statement the width.
Any language on the list works, code is kept as you type, and a reload returns
to the running contest.

Scoring is ICPC's: most solved, then lowest penalty. A solve costs the minute it
was submitted plus 20 for each rejected try before it. Compile errors are free,
and so are tries on problems never solved. A submission counts when it was sent
inside the window, even if the verdict arrives after the end. The scoreboard
replays each guildmate's first run of the same set at the same point on the
clock. Nothing is stored as a score: [contest-score.ts](src/lib/contest-score.ts)
ranks the judged submissions themselves, so the page can't disagree with them.
Afterwards the results stay on the set page, with mistake tagging for problems
you tried and didn't solve.

**Connecting Kattis.** Starting a contest asks for it once, in two steps:
download your key file (`.kattisrc`) from Kattis, then drop it in. The key is
checked with Kattis before it is saved, stored encrypted, and removable under
**Settings → Kattis account**. A contest can't start without it, and solves in a
contest can't be marked by hand. The exception is a server where Kattis judging
isn't set up: nobody can connect there, so you submit on Kattis yourself and mark
each solve. The same editor opens any single problem from its URL. The operator sets one key to turn judging on, see
[setup](DEPLOY.md#bootcamp-and-open-kattis).

CP Trainer does not scrape Kattis accounts or historical submissions. Solves
marked by hand stay separate from judged ones (`manual` and `kattis_cli`), and
only judged ones can score in a bootcamp. Personal solved totals count distinct
problem IDs.

### Hints and techniques (AI)

Codeforces tags are broad (`dp`) and Kattis has none. So the worker can have
Claude work out a solution to each problem and file it under one to four
techniques from a fixed list of 88, such as Knapsack or Segment Tree
([solver.py](worker/solver.py)). It is off until the operator
[turns it on](DEPLOY.md#ai-problem-solver).

**Each problem is solved once** and the result is shared by everyone. Syncs and
page loads never call the model. Only a failed attempt is sent again, three
times at most. A total spending cap covers everything, counting requests still
in flight at their worst case.

You see the results in two places. Each area page lists its **Techniques**, and
each technique lists its problems from both judges. **Hint**, on an ICPC set and
on the solve page, names the technique first and shows the approach only on a
second click. Both leave out any problem you are competing on at that moment, in
a virtual contest, bootcamp round, duel, team duel, guild contest or battle. An open
bootcamp round counts for the whole guild, since anyone may still join. The
server checks this, not the page.

It can be wrong, and the page says so. Codeforces offers no statements through
its API, so there the model gets the title, tags and rating, and is told to say
when it doesn't recognize the problem. Kattis statements are read only when
their page carries an open license. **None of this affects mastery scores.** That
waits until its accuracy has been measured against hand-labelled problems.

ICPC problems stay out of the mastery model on purpose — Kattis carries no
topic tags and its 1–10 difficulty is not CF-comparable, so mixing it in would
corrupt a scale that is currently calibrated. Mistake tags from ICPC sessions
*do* feed the mistake analytics totals.

## Deliberately deferred (schema already accommodates)

- **ICPC/NAC curated grind modes** — a hand-built `contest → topic` mapping, so
  a category page could recommend "the DP problems from past NAC sets".
Multi-user auth is no longer deferred: sign-in, sessions, per-device tokens and
guild membership are all built. See the Guild and Auth sections above.
