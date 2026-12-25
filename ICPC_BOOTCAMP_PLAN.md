# CP Trainer ICPC Bootcamp and Open Kattis implementation plan

> **Implementation update · feature/icpc-bootcamp**
> See the [current rules](README.md#icpc-bootcamp), [worker setup](DEPLOY.md#bootcamp-and-open-kattis)
> and [migration 009](db/migrations/009_bootcamp.sql). The sections below preserve the design proposal.
> The implemented pilot adds a one-hour first-solve sprint, weekly three-topic
> marathons and a points league alongside team and individual ICPC rounds.
> Registration closes at the start. Assignments use selected round problems.
> Score reviews are visible within the bootcamp. Credential and submission
> diagnostics stay private. Public handle verification, standalone curricula,
> organizer score overrides, mixed-judge rounds and a scoreboard freeze remain
> future work. Validate the official client against a real account before rollout.


**Status:** Proposed. The multi-guild foundation is in the separate `feature/multi-guilds` worktree. Team formation, shared bootcamp contests, and integrated Kattis judging are planned.

## 1. Product goal

Give competitive programming clubs a place to run repeatable ICPC team practices. A member signs in with GitHub, joins one or more guilds, and can build a team of three inside an **ICPC Bootcamp**. Organizers schedule team and individual rounds, choose practice sets, and review how participants performed. On a public Open Kattis problem, a member can read the statement, submit one C++ file from CP Trainer, and see Kattis's judgment.

A normal session should feel like this:

1. Open the bootcamp invite, sign in with GitHub, and explicitly join the guild.
2. Create a team or accept an invitation from a teammate. The team becomes ready when three members have accepted.
3. Register for a round, meet in the contest lobby, and start when the shared clock starts.
4. Read a problem, copy the samples, submit with your own connected judge account, and see the verdict. An eligible result updates your team's scoreboard.
5. Review solves, wrong attempts, and topics to practice after the round. Run another set and compare the results.

### Guild types

| | Club | ICPC Bootcamp |
| --- | --- | --- |
| Membership | Invite links and codes, member roles, active guild switcher | The same membership and switching |
| Home | Existing standings, champions, activity and arena | Practice schedule, roster, invitations, team readiness and recent results |
| Teams | Existing club experience | Persistent teams of three and a member directory |
| Contests | Existing guild contest, duel, and battle flows | Scheduled team and individual rounds with shared clocks and problem sets |
| Analytics | Existing member standings | Team and individual progress, round history, attendance and upsolving |

Membership, role, and team affiliation belong to a specific guild. A member can belong to multiple Club and Bootcamp guilds and can be on a different team in each Bootcamp. The active-guild preference controls which guild is open. The server verifies membership and role for every guild-scoped action. Signing in, opening an invite, and joining a guild are separate actions.

## 2. What exists today

| Area | Reuse |
| --- | --- |
| CP Trainer identity | GitHub OAuth, server-side Postgres sessions, linked Codeforces handle and existing user IDs. See [auth.ts](src/lib/auth.ts). |
| Guild foundation | `guilds.kind`, `guild_memberships`, invites, active guild, scoped standings and arena routes. See [migration 008](db/migrations/008_multi_guilds.sql) and [guild queries](src/lib/guild-queries.ts). |
| Codeforces import | Python worker mirrors submissions with its own rate-limited client and computes mastery. See [sync.py](worker/sync.py) and [cf_api.py](worker/cf_api.py). |
| ICPC archive | Existing public Kattis contest sets and personal timed practice under `/icpc`. The schema has sets, set problems, sessions, attempts and manually recorded solves. See [schema](db/schema.sql) and [ICPC practice](README.md#icpc-practice-kattis). |
| Guild contests | Existing Codeforces-oriented individual contest and its arena worker. Reuse lobby, clock and standings UI where behavior matches. See [contest tables](db/schema.sql) and [arena worker](worker/arena.py). |
| Kattis prototype | The separate **Kattis test** Flask app proved a real Hello World submission. It has pasted `.kattisrc` credentials, per-user encrypted storage, a SQLite queue, a wrapper around official `submit.py`, verdicts and links, optional Wrong Answer case number, and MathJax rendering of sanitized statement HTML. Use `app.py`, `run_kattis.py`, `judge.py`, and `templates/index.html` as implementation references. |

The integration belongs in CP Trainer's Next.js app, Postgres database, and Python worker. Port the Kattis adapter and rendering behavior. Use CP Trainer's existing GitHub identities throughout and ask members to connect Kattis again inside CP Trainer. The Flask user database, job queue, local configuration, and keys are prototype-specific.

## 3. Judge data and capabilities

| Capability | Codeforces | Open Kattis |
| --- | --- | --- |
| Connect identity | Link a public Codeforces handle. `user.info` provides public profile data. | Paste the personal `.kattisrc` downloaded from Open Kattis. CP Trainer needs the username and token. |
| Past solved problems | Page public `user.status` for the linked handle. An `OK` verdict counts as a solve. Deduplicate by canonical problem ID. The existing bulk sync uses the worker's shared rate limiter and only advances its cursor after a complete walk. | The available integration has no documented public account-history API comparable to `user.status`. Preserve the repo rule against crawling users or submission history. |
| Solves available in CP Trainer | Existing mirrored submissions and the current sync watermark. Public visibility and freshness determine what is available. | Results from submissions created through CP Trainer, plus explicit manual solves in personal practice. Existing external solves may be marked by the user, with their provenance shown. |
| Contest evidence | An eligible Codeforces submission from a registered handle, in the contest window, after sync. | A CP Trainer submission bound to the contest entry and judged by Open Kattis. Manual solves remain useful for practice. Ranked scores require judge-backed evidence. |

Sources: [Codeforces API methods](https://codeforces.com/apiHelp/methods#user.status), [Codeforces API limits](https://codeforces.com/apiHelp), [Kattis submit client guide](https://open.kattis.com/info/submit), and [CP Trainer invariants](AGENTS.md).

A verified judge result, a manually recorded solve, and an unknown history should look different in the UI and in API data. Deduplicate the same problem within each metric. Report the latest successful mirror time for Codeforces and show Kattis coverage as “Submissions made through CP Trainer” or “Recorded in CP Trainer” as appropriate. Leave existing Codeforces-calibrated mastery and rating calculations scoped to their existing evidence. Kattis difficulty can remain useful for Kattis filters and assignments on its own scale.

Codeforces validates that a public handle exists. Ownership verification is a separate prerequisite for ranked rounds open to untrusted participants. Use an organizer-confirmed roster for a private pilot and define a verified-link policy before broader release.

## 4. Open Kattis integration

### Problem reading and math

1. Accept a pasted `https://open.kattis.com/problems/<id>` URL or take the canonical Kattis problem from an ICPC archive set. Parse the identifier on the server, reject unsupported hosts and paths, and reconstruct the outbound URL from the fixed Open Kattis origin. Fetch the public statement without a member credential. Bound response bytes and time, and validate any explicitly supported redirects before following them.
2. Extract the title and the **whole statement subtree**, including its headings, lists, tables, samples, figures and inline formatting. Start with the prototype's selectors and maintain saved HTML fixtures. Resolve relative links against the canonical URL. Sanitize the subtree with an allowlist that preserves math markers, sample formatting and safe resources. Strip active elements, event handlers, page styles, forms and unsafe URLs. Keep sample whitespace when rendering and copying.
3. Use the prototype's second approach for math: preserve the marked DOM and original TeX, then use pinned, self-hosted MathJax with the matching fonts to typeset only the statement container after it mounts or changes. Clear the prior MathJax typesetting when switching problems. Keep display math horizontally scrollable. For the triangle-grid regression, the equation must retain the words “and y are integers” between the variables and the coordinate bounds. The previous conversion lost prose inside math.
4. Cache sanitized results by problem ID and parser version, with normalized sample pairs for copy buttons where available. Keep a link to the original problem. If a selector breaks, an image cannot be rendered, or MathJax fails, use the safe content that remains and explain the failure. Use the upstream link for unsupported layouts. Transferring the entire Kattis page would bring navigation, scripts and third-party behavior into the app. A separate, isolated document renderer is a later option for statement layouts that demonstrably need it.

### Connecting credentials

1. **Paste.** Under Settings → Judge accounts, provide a paste box for the full `.kattisrc`, a download link, and Connect or Replace and Disconnect actions. Use the signed-in CP Trainer user ID. Derive it from the session on every request. Gate writes with the existing same-origin protection. Keep the paste in memory for the request and clear the field after a successful save.
2. **Parse.** On the trusted service, parse bounded INI input with interpolation disabled. Accept `[user]` username and token only. Reconstruct the Kattis configuration from a fixed Open Kattis origin. Discard extra fields such as custom endpoints. The browser receives connection metadata, never the token or pasted file. “Saved” means the configuration was stored. Update the connection status when a supported Kattis authentication attempt succeeds or fails.
3. **Encrypt.** Use the Python `cryptography` library's Fernet authenticated encryption, as in the prototype, with a generated key delivered by the secret manager. In production, put encryption and decryption in the private Kattis worker service and the key only in that service. The web app forwards the paste through its authenticated internal connection. Store a versioned encrypted record bound to the provider, user and connection version. Check that binding upon decrypting so moving ciphertext to another row cannot switch accounts. Keep database backups and keys under separate permissions. Separate local and production keys.
4. **Decrypt for one submission.** The worker verifies ownership and the current connection version before decrypting. It passes the normalized credential to the pinned CLI adapter over stdin. A job never reads the host's default `~/.kattisrc`. Keep the token out of argv, environment variables, browser storage, queued job payloads, observability and error messages. Clear child sessions and temporary files after the job.
5. **Rotate or disconnect.** Use versioned keys and the library's rotation support. Deploy the new primary key while retaining the prior key for reads, re-encrypt stored records and verify they can be read with the new key, then retire the prior key according to the backup restore window. If a key is lost, require a new paste. If credentials are potentially exposed, direct the user to manage or replace their token on Kattis. Disconnect revokes local access and cancels queued jobs. A submission already delivered to Kattis may still finish.

Security evidence should come from tests and access controls. With a database dump alone, there should be no readable tokens. Wrong-key, changed-ciphertext and cross-user record tests must fail closed. Verify that another member, captain or organizer cannot see or use a user's credential. Check request logs, subprocess output and stored history for plaintext. The worker needs plaintext while authenticating. A compromised worker or leaked encryption key can expose credentials, so restrict worker access, limit privileges and plan rotation and recovery. [Fernet and key rotation](https://cryptography.io/en/stable/fernet/).

### Submit and show the actual verdict

| Step | Implementation |
| --- | --- |
| Accept a job | Validate the session, problem, connected account, language and code size. For a contest, validate the entrant, problem, and server-side deadline in the same transaction. Persist a job with an idempotency key scoped to the user. Return `202` with the job ID. Keep the editor contents on a validation, submission or provider failure. |
| Run the client | Claim jobs atomically in Postgres, with bounded concurrency, expiry and a lease. Write a private temporary `<problem-id>.cpp`. Run a configured, pinned official `submit.py` with explicit problem ID, C++ language, and a noninteractive adapter. Use an argv array and a dedicated process with CPU, memory, timeout and output bounds. CP Trainer sends source to the judge for execution. |
| Kattis request | The official client authenticates with the pasted username and token and obtains a Kattis session. Its multipart submission includes the file bytes under `sub_file[]`, `problem` set to the Kattis ID, and `language` set to `C++`, plus the official client's form fields. CP Trainer session cookies, team details and guild data stay inside CP Trainer. |
| Kattis response | The client extracts a numeric submission ID, constructs the canonical Open Kattis submission URL, and uses its authenticated judgment flow. Record the ID as soon as available. The submission link may require the owner to sign in to Open Kattis to open it. |
| Progress | Return `Queued` then `Judging` with an optional compile or run phase. When supported by the pinned client and visible to the account, display the reported test-case progress. Verify the meaning of the reported index against fixtures and Kattis's display. When the field is absent, show the phase or “Judging…” alone. |
| Result | Preserve Kattis's actual verdict and map it to a typed value for CP Trainer. Cover Accepted, Wrong Answer, Time Limit Exceeded, Memory Limit Exceeded, Compile Error, Run Time Error, Output Limit Exceeded, judge errors and unknown statuses. Show a bounded plain-text compiler message where available. For Wrong Answer, show “Failed on test case N” only when Kattis reports a reliable positive index. This feature exposes the index only. Secret test inputs and expected output remain with the judge. |
| Recover | On a timeout, show the known submission link and an unresolved status. Resume the supported status check for that ID where available. If delivery may have happened but the ID is missing, show “Check Kattis before resubmitting.” Only automatically retry a failure known to precede submission or an idempotent status read. Prevent duplicate uploads after worker restarts or repeated clicks. |

Use fixtures against the pinned official client's config and judgment interfaces. The current client reads a submission-specific JSON response containing a status ID and, where present, test-case or feedback fields. It uses the `X-Kattis-Nextpoll` header to pace polls. Keep that behavior to the approved, authenticated path for the job just sent. Confirm the supported integration with the service operator before enabling hosted automated submissions. If the approved client cannot retrieve a verdict, keep the link and surface the unresolved result. [Official CLI source](https://github.com/Kattis/kattis-cli/blob/master/submit.py), [Kattis verdicts](https://support.kattis.com/support/solutions/articles/79000141261-list-of-possible-judgements), and [Kattis secret test data](https://support.kattis.com/support/solutions/articles/79000138570-why-don-t-you-provide-the-secret-test-data-).

Keep full source only while needed for a queue job. Start with the prototype's bounded approach and decide explicit retention before rollout. A suggested starting policy is a 10-minute queued-job expiry, prompt deletion of source after claim delivery or terminal failure, at most seven days for verbose judge diagnostics, and retention of authorized verdict metadata for contest history. If a queued job stores source in Postgres, use restricted storage and encryption at rest, and verify cleanup on success, expiry, disconnect, and worker recovery. Keep personal drafts in the editor when a submission fails. Do not automatically put source or raw judge responses in a team feed.

## 5. Bootcamp teams and invitations

- Show the Bootcamp home to every guild member. A solo member can attend an individual contest and see the bootcamp schedule while looking for teammates.
- A member creates a named team and becomes its captain and first accepted member. The captain selects two teammates from the guild roster and sends one invitation per remaining seat. Invitees receive a private inbox entry with **Accept** and **Decline**. Captains can withdraw or resend invitations after expiry.
- Allow one active team per member per bootcamp. Only three accepted seats can exist, and only a full team can register for a team contest. Make invitation acceptance transactional. Lock the team and check remaining capacity, current guild membership, invitation state and membership in other teams in that guild. A repeated acceptance returns the existing result. Closing the last seat closes any other pending invitation.
- Team membership and guild membership are independent. Accepting a team invitation requires an existing guild membership. Leaving a team leaves the guild membership in place. Leaving the guild closes the member's team seat and removes access to future guild pages. If a captain leaves, transfer captaincy to the longest-standing remaining accepted member. Archive an empty team. Record the roster used by past rounds separately.
- Start with guild leaders and officers as bootcamp organizers. They can publish rounds, read guild-scoped training results and moderate rosters. Captains can manage their own team. Organizer roster changes require an audit entry. Captains and organizers use the same permission checks as normal members for accessing source, judge links and credentials.

### Bootcamp screens

| Screen | MVP content |
| --- | --- |
| Overview | Next practice, today's registration and check-in, team status, pending invitations and recent rounds |
| Teams | Roster directory, open seats, captain controls, create team and invitations |
| Training | Organizer-published practice sets, due dates, per-team or per-member completion, and prior-solve coverage where available |
| Contests | Upcoming, active and completed rounds. Lobby, standings, results and upsolve links |
| Insights | Attendance, solve counts, first solve times, penalty breakdown, repeat verdicts and topic coverage with linked evidence |
| Manage | Invite codes, roles, schedule controls, visibility and audit history |

Later iterations can add optional “looking for team” status, team availability, captain handoff requests, post-round recap notes and coach-assigned upsolve targets. Team participation and roster history should be usable before adding these features.

## 6. Contests, scoring and insights

### Contest workflow

1. A leader or officer drafts an **individual** or **team** event. Choose a named ICPC archive set or a curated list of canonical problems. Configure start, duration, registration cutoff, and whether a later upsolve phase is enabled. Store UTC times and display the member's local time. Start the first ranked team pilot with one judge per contest, preferably Kattis after the real-submission gate passes. A Codeforces-backed round can use the existing sync path once its eligibility and timestamp matching are verified.
2. An individual registers their own account. A team captain registers the full accepted roster. Enforce one entrant per member per contest. Freeze the problem list and entrant rosters at the scheduled start, including the registered handle for any Codeforces-backed entry. Publish problems at the start. Use server time with the same boundaries for submission, scoring, expiration and resume.
3. Use the same editor and verdict UI for practice and competition, with the event name and clock prominent during a round. Each team member uses their own Kattis account. Store the submitting member and the frozen team entry on every contest attempt. Recheck current guild membership on writes. Later roster changes cannot alter old results.
4. Count eligible results submitted in `[starts_at, ends_at)`. Use the verified source timestamp for Codeforces. For Kattis, define the server's accepted-for-judging time and an explicit queue deadline, and keep both the local receipt and any known judge timestamp. Give on-time jobs a bounded settlement window after the contest closes and label the standings provisional while eligible jobs are pending. Treat delivery failures or ambiguous jobs as unresolved for organizer review, never as wrong answers. Preserve decisions and reasons.
5. Finalize the round after results settle. Show a per-problem timeline and subsequent upsolves. Upsolving gets separate records and never changes the original scores. A future scoreboard freeze can hide recent results while still recording submissions. Start with visible live standings.

### ICPC-style scoring for team and individual rounds

- Sort by number of distinct problems accepted, descending. Break ties by total penalty minutes ascending, then by earliest last accepted submission. If those match, share the place and use a stable display order.
- For each solved problem, add elapsed whole minutes to the first accepted submission plus 20 minutes per earlier eligible rejected run for that problem. Exclude compile errors, unresolved provider failures and attempts after the first Accepted. Define the permitted rejection types explicitly. Unsolved problems add zero penalty.
- Example. Two Wrong Answers, then one Compile Error, then Accepted at minute 37 give **1 solved, 77 penalty minutes**. The Compile Error adds zero minutes.
- Recompute that entrant's score from recorded attempts ordered by submission time and a stable tie-break ID. This handles late results and avoids double-counting repeated provider callbacks or polling updates. Corrections require an audit record and the same deterministic recomputation. [ICPC Regional Rules](https://icpc.global/regionals/rules).

### Metrics and visibility

| Metric | Definition and audience |
| --- | --- |
| Team comparison | Solves per round, penalty, time to first Accepted and shared practice attendance. Visible within the bootcamp with filters for season and round. |
| Problem review | Attempts before AC, solve time, most frequent judge verdict, unsolved problems and later upsolves. Show if an event was judged, manual practice, or incomplete. |
| Topic coverage | Deduplicate solved canonical problem IDs across the roster. Show evidence counts, recency and judge coverage. Use existing CF topic mappings and organizer-curated Kattis tags as available. Missing tags appear as unclassified. |
| Individual contribution | Member can review their submits and upsolves. Team members can see team contest events and approved practice contributions. Submission counts alone cannot measure discussion, design, debugging or collaboration. |
| Coach review | Attendance, incomplete team rosters, upcoming deadlines, shared practice and team trends. Keep private mistake notes, credential status details and source outside organizer reports unless the user explicitly shares relevant material. |

Store evidence and immutable contest facts so each metric can be explained later. Refresh aggregate views on committed changes and show when upstream results are stale. Use the existing guild-scoped real-time stream for invalidation hints. Keep inbox events addressed to their recipients and publish no token, source, private submission URL, or compiler output through a guild broadcast.

## 7. Data model and interface boundaries

The following are proposed logical records. Reuse current table and endpoint shapes where they fit. Introduce additional migrations after 008 once the contracts are agreed.

| Record | Fields and constraints |
| --- | --- |
| `bootcamp_teams` | Guild ID, unique active name within guild, captain, created/archive timestamps |
| `bootcamp_team_members` | Guild ID, team ID, user ID, joined/left timestamps. Composite scope for joins. Unique active `(guild_id, user_id)`. Transactional seat cap of three. |
| `bootcamp_team_invitations` | Guild/team/invitee/inviter, state, expiry, response time. One pending invitation per team-invitee pair. Tie acceptance to the current guild membership. |
| `bootcamp_rounds` and `round_problems` | Guild, organizer, format, judge, schedule, lifecycle, scoring configuration, ordered canonical problem IDs and unique problem labels |
| `round_entries` and `round_entry_members` | One user or team per entry. Member rows hold frozen user IDs and declared judge identity. Unique `(round_id, user_id)` prevents duplicate entrants. |
| `judge_connections` | Owner, judge, encrypted data, key version, connection version and status. Unique active connection per user and judge. |
| `judge_jobs` | Owner, provider, canonical problem, optional round/entry, external submission ID, queued/sent/settled timestamps, safe status, lease and idempotency key. Track explicit ownership and expiry for short-lived source. |
| `round_attempts` | Round/entry/problem, submitting member, provenance, trusted submission time, judge verdict and evidence pointer. Unique per provider result or job so retries cannot add a score twice. |
| `bootcamp_assignments` | Guild, organizer, ordered set or problem references, due date and audience. Derive completion from visible eligible evidence. |

Use `problem_catalog(source, external_id)` as the canonical reference. Record final Kattis judge results as a distinct source such as `kattis_cli` in the existing submissions model if downstream filters remain correct. Audit dashboard, solved checks, recommendation, guild standings and mastery queries before enabling it. Test deduplication when a previously manual Kattis solve later receives a judged result. Keep existing solo and arena contest behavior intact while team scoring is introduced.

**Web endpoints and screens.** Example endpoints are `GET /api/kattis/problems/:id`, `PUT/DELETE /api/kattis/connection`, `POST /api/kattis/submissions`, and `GET /api/kattis/submissions/:id`. Round/team actions use an explicit guild ID and round/team ID. The routes resolve identities from session and database, cross-check all resource relationships, and return bounded status data. Captains get roster capabilities, entrants get contest submission capabilities, and only the submitting user gets private judge diagnostics. The Python adapter and credential-processing API are internal worker capabilities authenticated with a service secret. Browsers call CP Trainer for job status.

**Queue and live delivery.** Persist pending jobs and transitions in Postgres so a web restart leaves the work recoverable. Ensure one effective winner claims each job even under concurrent workers. Save results and score updates transactionally, then notify listeners. Reuse the existing guild SSE path with a direct database URL for LISTEN and guild membership validation, including on revocation. Use bounded backoff for polling or reconnects. Keep judge traffic out of page rendering so navigation can open the page before a judge finishes.

## 8. Delivery sequence and acceptance gates

| Phase | Deliverable | Gate |
| --- | --- | --- |
| 0. Foundation and demo parity | Land the existing multi-guild change. Document the prebuilt local web process, separate local DB, registered GitHub localhost OAuth callback, and local Python worker against the same DB. Seed the curriculum and public demo fixtures. | Existing Club data, membership roles and invite links survive migration. Join a Club and Bootcamp, switch twice, and check another tab cannot write to the wrong guild. The demo shows whether sync is disabled, waiting, running, complete or failed. One public linked CF account goes from empty to mirrored with a completed sync. |
| 1. Read Kattis inside CP Trainer | Problem loader and statement pane on the existing ICPC practice page behind a flag. | Hello World loads; Take Two Stones samples preserve whitespace; triangle-grid math preserves prose; figures, tables and wide display math work on desktop and mobile. Broken markup gives a useful fallback. |
| 2. Judge a personal submission | Settings paste flow, encrypted connection, queue, official CLI adapter and status card. | On an authorized test account, submit a C++ program that prints `Hello World!` followed by a newline. See Queued/Judging, then actual Accepted. Open the link signed in to the same Kattis account and confirm the same result. Run one wrong submission and a compile-error fixture. Verify missing case info, invalid credentials, timeout, two-user isolation and duplicate-click behavior. |
| 3. Bootcamp teams | Bootcamp home, guild member directory, teams, invitation inbox and roster rules. | Three accounts form one team using invitations. A fourth cannot take a seat. Concurrent accept requests and leave/rejoin preserve constraints. The same user can form a different team in another Bootcamp. |
| 4. Shared rounds | Organizer publishing, individual/team registration, frozen roster, shared clock, eligibility, result ingestion and scoring. | Run one short individual round and one team round. Check both judges' supported intake paths separately, scoring ties, earlier WA, excluded compile error, post-deadline rejection, late result settlement, and historical roster preservation. |
| 5. Insights and pilot | Round reviews, upsolving, assignments, coach view and coverage indicators. | Private-pilot members can explain their scoreboard from raw evidence. Manual Kattis solves remain distinct. Missing and stale histories are visible. Collect feedback on practice flow and team metrics before widening access. |

### Operational checks and rollout

- Use separate worktrees, local and staging databases, and environment-specific secrets. Local GitHub sign-in must return to the exact registered localhost callback. Serve the local demo as a prebuilt preview when testing interaction speed.
- Run and monitor the Python worker with the same local database as the web app. Provide readiness for the database, worker, CLI, and key configuration. Linking a handle can succeed while its history remains empty. Status should say **Sync worker unavailable** or **Not started** where applicable, and offer a retry once the worker is reachable. Give stages and counts for active sync, and a last-run state for failed or stale imports. The current demo previously had a linked handle and rating with zero history because it ran the web process without the worker.
- Keep one rate-limited Codeforces traffic path per deployment. Set per-user and global Kattis submission limits, queues and timeouts. Observe queue age, provider failures, unresolved jobs, last successful CF sync and time to render pages. Redact account secrets and code. Measure first and repeat navigation in the prebuilt preview and show a loading state only when the page is actually waiting.
- Make statement viewing, personal judging, and Bootcamp rounds independently switchable. Disabling judging stops new jobs and drains or cancels eligible queued jobs safely. Existing result rows and league history remain available. Update the [README](README.md) and [deployment runbook](DEPLOY.md) with the worker and migration steps as each phase lands.
- Before production, replay migrations on a copy of the schema with representative existing Club and ICPC data. Verify authorization, invite deduplication, concurrent queue claims, scorer determinism, worker restart and key rotation. Verify source cleanup and reproducibility of scores during rollback.

### Decisions to confirm before the pilot

1. Who can organize a bootcamp, invite teammates, and view individual practice metrics? Default to leaders/officers organizing and captains inviting from their own guild.
2. Which Kattis feedback is reliably available through the approved CLI version? Gate live test progress and failed case numbers on validated fields.
3. What participation and visibility rules apply to roster changes, judge sharing and Codeforces handle ownership? Start with one team per bootcamp, frozen contest rosters and organizer-confirmed private pilot participants.
4. How long should source, diagnostics and contest result metadata be retained? Keep source short-lived and treat score evidence separately.
5. Which practice modes ship first? Start with public archived Kattis sets and single-judge judging for the team pilot, plus a separate individual test. Add mixed-judge rounds, scoreboard freeze, or public tournaments after the core practice workflow is stable.
