-- CP Trainer schema (handoff §3).
-- Spine: objective record (submissions, mirrored from the judge) and subjective
-- record (attempts + mistakes, supplied by the user) are separate tables,
-- reconciled by (user_id, problem_id, time window) — never merged.
-- Every user-owned table carries user_id: multi-tenant from day one.

create table if not exists users (
  id            bigserial primary key,
  cf_handle     text unique,
  display_name  text,
  -- baseline from CF user.info; used to map rating_estimate -> 0-100 score
  cf_rating     int,
  cf_max_rating int,
  cf_rank       text,
  -- Overall ability fitted from in-contest performance (worker/estimator.py).
  -- Calibrated against CF's own scale, so it is comparable to cf_rating but
  -- reflects "can solve during a round" rather than rank/speed.
  ability_estimate real,
  ability_se       real,
  -- How much the problems the user CHOOSES to engage with inflate an estimate
  -- versus the full contest sets. Subtracted from per-topic fits so topic
  -- estimates land on the same calibrated scale. See mastery.py.
  selection_offset real,
  created_at    timestamptz not null default now()
);

-- Written by worker/topics.py: 8 areas (division = 'Category', slug 'cat-*')
-- and one topic per Codeforces tag (division = 'Topic'), whose parent_id and
-- category_slug both point at its area.
create table if not exists topics (
  id            bigserial primary key,
  slug          text unique not null,
  name          text not null,
  parent_id     bigint references topics(id),
  division      text,
  ordering      int,
  category_slug text
);

-- Seeded from the CF problemset; syncs add anything it lacks.
-- 'active' = usable by the recommender (v1: CF-linked only; Kattis rows kept inactive).
create table if not exists problem_catalog (
  id               bigserial primary key,
  source           text not null default 'cf',        -- 'cf' | 'kattis' | 'cses' ...
  external_id      text not null,                     -- e.g. '1234A' for cf
  title            text not null,
  url              text not null,
  contest_id       int,                               -- CF contest, for full-set lookups
  rating           int,                               -- CF difficulty, nullable
  tags             text[] not null default '{}',
  difficulty_label text,                              -- unused; was usaco.guide's label
  kattis_difficulty real,                             -- Kattis 1.0..9.9 scale

  active           boolean not null default true,
  unique (source, external_id)
);

create table if not exists problem_topics (
  problem_id bigint not null references problem_catalog(id) on delete cascade,
  topic_id   bigint not null references topics(id) on delete cascade,
  -- Only 'cf_tag' is written now; 'usaco_guide' stays legal so this file still
  -- describes databases created before the switch.
  origin     text not null check (origin in ('usaco_guide', 'cf_tag')),
  primary key (problem_id, topic_id, origin)
);

-- OBJECTIVE: mirrored from the Codeforces API. The judge wins on these facts.
create table if not exists submissions (
  id                     bigserial primary key,
  user_id                bigint not null references users(id),
  problem_id             bigint references problem_catalog(id),
  -- CF author.participantType: CONTESTANT / VIRTUAL / OUT_OF_COMPETITION are
  -- first-encounter timed attempts (the regime CF problem ratings are
  -- calibrated for); PRACTICE means unlimited time and editorials available.
  -- The estimator weighs these very differently.
  participant_type       text,
  verdict                text,               -- OK, WRONG_ANSWER, TIME_LIMIT_EXCEEDED, ...
  language               text,
  submitted_at           timestamptz not null,
  time_ms                int,
  memory_bytes           bigint,
  -- 'cf_api' = mirrored from the judge (objective).
  -- 'manual' = the user asserting a solve on a judge we cannot read (Kattis).
  --            Kept in this table so every "is it solved" query works unchanged,
  --            but distinguishable by source for auditing.
  source                 text not null default 'cf_api',
  external_submission_id bigint not null,
  unique (user_id, source, external_submission_id)
);
create index if not exists submissions_user_problem_time
  on submissions (user_id, problem_id, submitted_at);
create index if not exists submissions_user_time
  on submissions (user_id, submitted_at desc);
-- Still being judged. Nearly always empty, and looked up on every sync.
create index if not exists submissions_unjudged
  on submissions (user_id) where verdict is null or verdict = 'TESTING';

-- ---------------------------------------------------------------------------
-- ICPC practice sets (Kattis). Archival contest problem sets; see
-- worker/seed_icpc.py. Kattis has no public API and robots.txt disallows
-- /users and /submissions, so solve state can never be mirrored — it comes
-- from the app's own timer, or from an explicit "mark solved".
-- ---------------------------------------------------------------------------

-- level/region/series place a set on the real ICPC ladder; the classifier is
-- worker/icpc_taxonomy.py and is a pure function of `name`, so re-deriving
-- these never requires re-crawling.
create table if not exists contest_sets (
  id     bigserial primary key,
  source text not null default 'kattis',
  slug   text not null,                      -- the /problem-sources/<slug> name
  name   text not null,
  kind   text not null default 'other',      -- legacy; superseded by `level`
  level  text not null default 'other',      -- qualifier|regional|championship|world-finals|practice
  region text,                               -- North America|Europe|Asia|Global|Other
  series text,                               -- subgroup: Pacific Northwest, NWERC, NAC, ...
  year   int,
  url    text not null,
  unique (source, slug)
);
create index if not exists contest_sets_level_year on contest_sets (level, year desc);
create index if not exists contest_sets_series on contest_sets (series);

-- The sets on offer: those whose problems are exactly the real contest's, by
-- name, none missing and none added (checked 2026-12). Kattis files a shared
-- problem under one contest only, never published some old ones, and merges some
-- regionals, so a new set belongs here only once it has been compared too.
-- The rest are hidden, not deleted: deleting a set takes everyone's past
-- sessions on it as well.
create or replace view offered_sets as
select * from contest_sets where source <> 'kattis' or slug in (
  '2013 ACM-ICPC North American Qualifier',
  '2014 Greater New York Region ACM Regional Contest',
  '2014 ICPC North America Qualifier',
  '2015 Greater New York Region ACM Regional Contest',
  '2015 ICPC East-Central NA Regional Contest',
  '2015 ICPC North American Qualifier Contest',
  '2016 Greater New York Region ACM Regional Contest',
  '2016 ICPC North American Qualifier Contest',
  '2017 ICPC East-Central NA Regional Contest',
  '2017 ICPC Mid-Atlantic Regional Contest',
  '2017 ICPC North American Qualifier Contest',
  '2018 ACM-ICPC North Central North America Regional Contest',
  '2018 ICPC East-Central NA Regional Contest',
  '2018 ICPC Mid-Atlantic Regional Contest',
  '2018 ICPC Mid-Central Regional',
  '2018 ICPC North American Qualifier Contest',
  '2018 ICPC South Central USA Regional Contest',
  '2019 ICPC East-Central NA Regional Contest',
  '2019 ICPC Mid-Central Regional',
  '2019 ICPC North American Qualifier Contest',
  '2020 ICPC East-Central NA Regional Contest',
  '2021 ICPC East-Central NA Regional Contest',
  '2021 ICPC North America Division Championships',
  '2021 ICPC North America Regionals (February 26 2022)',
  '2021 ICPC North American Qualifier Contest (Jan 2022)',
  '2022 ICPC North America Championship',
  '2022 ICPC North America Qualifier',
  '2023 ICPC North America Championship',
  '2023 ICPC North America Qualifier 30 September',
  '2024 ICPC North America Championship',
  '2024 ICPC North America Qualifier',
  '2025 ICPC North America Championship',
  '2025 ICPC North America Qualifier',
  '2026 ICPC North America Championship',
  'ACM-ICPC World Finals 2019',
  'Central Europe Regional Contest (CERC) 2014',
  'ICPC 2012 North American Qualifier',
  'ICPC North America Championship 2021',
  'ICPC World Finals 2020',
  'ICPC World Finals 2021',
  'ICPC World Finals 2024',
  'ICPC World Finals 2025',
  'ICPC/SWERC 2025',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2012',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2013',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2014',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2015',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2016',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2017',
  'International Collegiate Programming Contest (ACM-ICPC) World Finals 2018',
  'Northwestern Europe Contest (NWERC) 2008',
  'Northwestern Europe Contest (NWERC) 2009',
  'Northwestern Europe Regional Contest (NWERC) 2014',
  'Northwestern Europe Regional Contest (NWERC) 2015',
  'Northwestern Europe Regional Contest (NWERC) 2016',
  'Northwestern Europe Regional Contest (NWERC) 2017',
  'Northwestern Europe Regional Contest (NWERC) 2018',
  'Northwestern Europe Regional Contest (NWERC) 2019',
  'Northwestern Europe Regional Contest (NWERC) 2020',
  'Northwestern Europe Regional Contest (NWERC) 2021',
  'Northwestern Europe Regional Contest (NWERC) 2022',
  'Northwestern Europe Regional Contest (NWERC) 2023',
  'Northwestern Europe Regional Contest (NWERC) 2024',
  'Rocky Mountain Regional Contest (RMRC) 2016',
  'Rocky Mountain Regional Contest (RMRC) 2017',
  'Rocky Mountain Regional Programming Contest 2018',
  'Rocky Mountain Regional Programming Contest 2019',
  'Rocky Mountain Regional Programming Contest 2020',
  'Rocky Mountain Regional Programming Contest 2021',
  'Rocky Mountain Regional Programming Contest 2023',
  'Rocky Mountain Regional Programming Contest 2024',
  'Southwestern Europe Regional Contest (SWERC) 2009',
  'Southwestern Europe Regional Contest (SWERC) 2014',
  'Southwestern Europe Regional Contest (SWERC) 2015',
  'Southwestern Europe Regional Contest (SWERC) 2016',
  'Southwestern Europe Regional Contest (SWERC) 2017',
  'The 2018 ICPC Asia Hanoi Regional Contest',
  'The 2019 ICPC Asia Danang Regional Contest'
);

create table if not exists contest_set_problems (
  set_id     bigint not null references contest_sets(id) on delete cascade,
  problem_id bigint not null references problem_catalog(id) on delete cascade,
  ordering   int,
  primary key (set_id, problem_id)
);

-- One virtual-contest run over a set: a single master clock, with each
-- problem worked inside it recorded as a normal `attempt` (attempts.session_id).
create table if not exists contest_sessions (
  id         bigserial primary key,
  user_id    bigint not null references users(id),
  set_id     bigint not null references contest_sets(id) on delete cascade,
  started_at timestamptz not null default now(),
  duration_s int not null default 18000,     -- 5 hours, the ICPC standard
  ended_at   timestamptz
);
create index if not exists contest_sessions_user on contest_sessions (user_id, started_at desc);
-- At most one open session per user.
create unique index if not exists contest_sessions_one_open
  on contest_sessions (user_id) where ended_at is null;

-- SUBJECTIVE: one timed session. The user supplies only what the judge cannot
-- know: when thinking started, and (via mistakes) why a submission was wrong.
-- WA counts / first-submit / AC times are DERIVED from submissions in
-- [started_at, ended_at] by the worker's reconcile step, not user-reported.
create table if not exists attempts (
  id                     bigserial primary key,
  user_id                bigint not null references users(id),
  problem_id             bigint not null references problem_catalog(id),
  started_at             timestamptz not null,
  ended_at               timestamptz,
  outcome                text check (outcome in ('ac', 'gave_up')), -- null while open
  time_to_first_submit_s int,
  debug_time_s           int,
  -- Set when this attempt happened inside a virtual contest run.
  session_id             bigint references contest_sessions(id) on delete set null,
  source                 text not null default 'timer'
);
create index if not exists attempts_user_time on attempts (user_id, started_at desc);

-- What counts in a virtual contest: anything the judge received while its clock
-- ran, plus solves the user marked by hand. Derived from the submission's own
-- time, so a verdict that arrives after the bell still lands in the contest.
create or replace view contest_runs as
with contests as (
  select id, user_id, set_id, started_at,
         least(ended_at, started_at + duration_s * interval '1 second') as closes
  from contest_sessions
)
select c.id as session_id, s.problem_id, s.verdict,
       floor(extract(epoch from s.submitted_at - c.started_at))::int as at_s
from contests c
join contest_set_problems sp on sp.set_id = c.set_id
join submissions s on s.user_id = c.user_id and s.problem_id = sp.problem_id
 and s.source = 'kattis_cli' and s.submitted_at >= c.started_at and s.submitted_at < c.closes
union all
select c.id, a.problem_id, 'OK', floor(extract(epoch from a.ended_at - c.started_at))::int
from contests c
join attempts a on a.session_id = c.id and a.outcome = 'ac' and a.ended_at <= c.closes;

-- Structured post-mortem, fixed taxonomy (§6.2), attached to an attempt.
create table if not exists mistakes (
  id         bigserial primary key,
  attempt_id bigint not null references attempts(id) on delete cascade,
  tag        text not null,
  note       text,
  created_at timestamptz not null default now()
);
create index if not exists mistakes_attempt on mistakes (attempt_id);

-- DERIVED, materialized by the worker for fast dashboard reads.
-- contributors = the solved problems behind the score (transparency requirement).
create table if not exists topic_mastery (
  user_id            bigint not null references users(id),
  topic_id           bigint not null references topics(id) on delete cascade,
  score              real,
  rating_estimate    real,
  -- standard error of rating_estimate (Elo points) and the count of
  -- recency-weighted observations behind it; see worker/estimator.py
  estimate_se        real,
  n_eff              real,
  -- last submission of ANY verdict; drives freshness/stale (a failed attempt
  -- yesterday still means you touched the topic). last_practiced_at stays
  -- "last successful solve".
  last_activity_at   timestamptz,
  confidence         real,
  trend              int,          -- -1 | 0 | 1 vs previous window
  stale              boolean not null default false,
  solved_count       int not null default 0,
  recent_solve_count int not null default 0,
  last_practiced_at  timestamptz,
  contributors       jsonb not null default '[]',
  -- The score factors ACTUALLY used (level/evidence/freshness + the fit's
  -- inputs), so the UI can render the real arithmetic instead of re-deriving
  -- the formula and drifting out of sync with the worker.
  factors            jsonb not null default '{}',
  computed_at        timestamptz not null default now(),
  primary key (user_id, topic_id)
);

-- Upcoming-contest mirror (worker/contests.py). Global, not per-user: a
-- contest calendar is the same for everybody. One fetcher per source (CF's
-- official API, AtCoder via kenkoooo, CodeChef's public JSON, clist.by as an
-- opt-in umbrella for judges that permit nothing direct); a refresh replaces
-- only that source's rows, so a moved or cancelled contest simply stops being
-- listed and one judge failing never blanks the others. Readers additionally
-- filter `starts_at > now()` so a stale mirror never shows a started contest
-- as upcoming. Kattis has no contest feed (no API).
create table if not exists upcoming_contests (
  id          bigserial primary key,
  source      text not null default 'cf', -- which fetcher owns the row
  external_id text not null,              -- the judge's own contest id/code
  name        text not null,
  url         text not null,
  starts_at   timestamptz not null,
  duration_s  int not null,
  platform    text not null,              -- display name: Codeforces, AtCoder, LeetCode…
  fetched_at  timestamptz not null default now(),
  unique (source, external_id)
);
create index if not exists upcoming_contests_starts on upcoming_contests (starts_at);

create table if not exists sync_state (
  user_id                   bigint not null references users(id),
  source                    text not null,
  last_synced_submission_id bigint,
  last_run_at               timestamptz,
  status                    text,   -- 'ok' | 'running' | 'error'
  message                   text,
  primary key (user_id, source)
);

-- ============================================================================
-- Identity and guilds
--
-- v1 was single-user (`select * from users limit 1`). A shared leaderboard
-- needs real identity: GitHub OAuth (no password hashes in production), a
-- server-side session table, and a guild.
--
-- These are `alter`s rather than part of `create table users` above so that
-- this file stays replayable over a database created by any earlier version —
-- it is applied by `pnpm db:schema`, which existing installs also re-run.
-- db/migrations/ holds the same changes as an ordered upgrade path.
-- ============================================================================

alter table users add column if not exists github_id        bigint;
alter table users add column if not exists github_login     text;
alter table users add column if not exists avatar_url       text;
alter table users add column if not exists email            text;
alter table users add column if not exists last_seen_at     timestamptz;

-- Plain (not partial) unique index: Postgres already allows many NULLs in a
-- unique index, and a PARTIAL index can't be inferred by
-- `on conflict (github_id)`, which is exactly what the sign-in upsert uses.
create unique index if not exists users_github_id on users (github_id);

-- Opaque random token in an HTTP-only cookie; the row is the source of truth
-- so a session can be revoked server-side.
create table if not exists sessions (
  token      text primary key,
  user_id    bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  user_agent text
);
create index if not exists sessions_user on sessions (user_id);
create index if not exists sessions_expiry on sessions (expires_at);

-- Email and password sign-in, for local testing only (see passwordSignInEnabled
-- in src/lib/auth.ts). Production never writes here. Its own table, so that a
-- hash can't ride along with a `select` on users.
create table if not exists password_logins (
  user_id    bigint primary key references users(id) on delete cascade,
  email      text not null unique, -- lower case
  hash       text not null,
  created_at timestamptz not null default now()
);

create table if not exists guilds (
  id          bigserial primary key,
  slug        text unique not null,
  name        text not null,
  tagline     text,
  invite_code text unique not null,
  created_by  bigint references users(id) on delete set null,
  created_at  timestamptz not null default now()
);

alter table guilds add column if not exists kind text not null default 'club'
  check (kind in ('club', 'icpc_bootcamp'));

create table if not exists guild_memberships (
  guild_id  bigint not null references guilds(id) on delete cascade,
  user_id   bigint not null references users(id) on delete cascade,
  role      text not null default 'member' check (role in ('leader', 'officer', 'member')),
  joined_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create index if not exists guild_memberships_user on guild_memberships (user_id, joined_at);

-- --- real-time --------------------------------------------------------------
-- Writers NOTIFY; a single LISTEN connection fans out to every open SSE
-- stream. With a worker configured that listener lives in the worker
-- (worker/broadcast.py) and browsers stream from it directly; otherwise the
-- web app holds one per Node process (src/lib/realtime.ts). Either way a
-- writer publishes to every open leaderboard without knowing who is watching.
-- Payloads name the guild so a stream can filter by it. No guild, no traffic.

create or replace function notify_standings_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'mastery', 'guild_id', m.guild_id, 'user_id', new.user_id,
    'topic_id', new.topic_id, 'score', new.score, 'estimate', new.rating_estimate
  )::text)
  from guild_memberships m where m.user_id = new.user_id;
  return new;
end;
$$ language plpgsql;

drop trigger if exists topic_mastery_notify on topic_mastery;
create trigger topic_mastery_notify
  after insert or update on topic_mastery
  for each row execute function notify_standings_change();

create or replace function notify_solve() returns trigger as $$
begin
  if new.verdict is distinct from 'OK' then return new; end if;
  perform pg_notify('standings', json_build_object(
    'type', 'solve', 'guild_id', m.guild_id, 'user_id', new.user_id,
    'problem_id', new.problem_id
  )::text)
  from guild_memberships m where m.user_id = new.user_id;
  return new;
end;
$$ language plpgsql;

drop trigger if exists submissions_notify on submissions;
create trigger submissions_notify
  after insert on submissions
  for each row execute function notify_solve();

-- A verdict that BECOMES 'OK' must notify, not only a row inserted as 'OK'.
-- The arena loop (worker/arena.py) sees fresh submissions as TESTING first
-- and upserts the OK over them moments later — an UPDATE, which the
-- insert-only trigger above never fires for. Narrow WHEN: re-syncs re-upsert
-- every page they read, and touching an already-OK row must not re-announce
-- a solve from last month.
drop trigger if exists submissions_verdict_notify on submissions;
create trigger submissions_verdict_notify
  after update of verdict on submissions
  for each row
  when (old.verdict is distinct from new.verdict and new.verdict = 'OK')
  execute function notify_solve();

-- ============================================================================
-- The arena: duels and custom guild contests (db/migrations/005_arena.sql).
--
-- Both answer "who gets it first?" from the submissions mirror the worker
-- already maintains. Nothing here talks to a judge: problems are picked from
-- problem_catalog (pure SQL), and solves are detected by the worker's arena
-- loop (worker/arena.py), which polls only while a duel or contest is live so
-- an idle install still lets a scale-to-zero database sleep.
--
-- Neither carries any rating: nothing writes to topic_mastery or
-- ability_estimate, and losing a duel costs nothing but pride.
-- ============================================================================

create table if not exists duels (
  id            bigserial primary key,
  guild_id      bigint not null references guilds(id) on delete cascade,
  challenger_id bigint not null references users(id) on delete cascade,
  opponent_id   bigint not null references users(id) on delete cascade,
  -- Chosen on accept, not on challenge: picking early would let the
  -- challenger scout the problem while the invitation sits unanswered.
  problem_id    bigint references problem_catalog(id),
  status        text not null default 'pending' check (status in
                  ('pending', 'declined', 'cancelled', 'expired', 'active', 'finished')),
  -- 'solve' (someone got AC), 'forfeit' (someone conceded; the other wins),
  -- 'timeout' (nobody solved it — a draw, winner_id stays null).
  finish_reason text check (finish_reason in ('solve', 'forfeit', 'timeout')),
  winner_id     bigint references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  started_at    timestamptz,
  deadline_at   timestamptz,
  finished_at   timestamptz,
  -- The judge's own timestamp of the winning submission — the fact the race
  -- is decided on.
  winning_submitted_at timestamptz,
  -- 006: 'classic' (one problem, first AC) or 'bullet' (a clock and a ladder
  -- of rounds — see duel_rounds). The alter-table lines further down add
  -- these to an existing install; here they exist for a fresh one.
  mode          text not null default 'classic' check (mode in ('classic', 'bullet')),
  duration_s    int not null default 2700,
  bullet_start_rating int check (bullet_start_rating between 800 and 2400),
  bullet_step   int check (bullet_step in (50, 100, 200))
);
create index if not exists duels_guild_recent on duels (guild_id, created_at desc);
create index if not exists duels_open
  on duels (challenger_id, opponent_id) where status in ('pending', 'active');

create table if not exists guild_contests (
  id            bigserial primary key,
  guild_id      bigint not null references guilds(id) on delete cascade,
  created_by    bigint references users(id) on delete set null,
  name          text not null,
  status        text not null default 'lobby' check (status in
                  ('lobby', 'active', 'finished', 'cancelled')),
  problem_count int not null check (problem_count between 1 and 10),
  rating_min    int not null,
  rating_max    int not null,
  duration_s    int not null,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  ends_at       timestamptz,
  finished_at   timestamptz
);
create index if not exists guild_contests_guild on guild_contests (guild_id, created_at desc);

-- Filled at start, not at creation: problems must exclude what every joined
-- player has already seen, and the field isn't known until the lobby closes.
create table if not exists guild_contest_problems (
  contest_id bigint not null references guild_contests(id) on delete cascade,
  problem_id bigint not null references problem_catalog(id) on delete cascade,
  ordering   int not null,                  -- 0-based; rendered as A, B, C…
  primary key (contest_id, problem_id)
);

create table if not exists guild_contest_players (
  contest_id bigint not null references guild_contests(id) on delete cascade,
  user_id    bigint not null references users(id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (contest_id, user_id)
);

create or replace function notify_duel_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'duel', 'guild_id', new.guild_id, 'duel_id', new.id,
    'status', new.status
  )::text);
  return new;
end;
$$ language plpgsql;

drop trigger if exists duels_notify on duels;
create trigger duels_notify
  after insert or update on duels
  for each row execute function notify_duel_change();

create or replace function notify_guild_contest_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'contest', 'guild_id', new.guild_id, 'contest_id', new.id,
    'status', new.status
  )::text);
  return new;
end;
$$ language plpgsql;

drop trigger if exists guild_contests_notify on guild_contests;
create trigger guild_contests_notify
  after insert or update on guild_contests
  for each row execute function notify_guild_contest_change();

-- Joining or leaving a lobby has to reach the other viewers of that lobby.
-- The guild id lives on the contest row, hence the lookup.
create or replace function notify_contest_players_change() returns trigger as $$
declare
  cid bigint;
  gid bigint;
begin
  cid := coalesce(new.contest_id, old.contest_id);
  select guild_id into gid from guild_contests where id = cid;
  if gid is not null then
    perform pg_notify('standings', json_build_object(
      'type', 'contest', 'guild_id', gid, 'contest_id', cid, 'status', 'players'
    )::text);
  end if;
  return coalesce(new, old);
end;
$$ language plpgsql;

drop trigger if exists guild_contest_players_notify on guild_contest_players;
create trigger guild_contest_players_notify
  after insert or delete on guild_contest_players
  for each row execute function notify_contest_players_change();

create or replace function notify_roster_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'roster', 'guild_id', m.guild_id, 'user_id', new.id
  )::text)
  from guild_memberships m where m.user_id = new.id;
  return new;
end;
$$ language plpgsql;

drop trigger if exists users_guild_notify on users;
create trigger users_guild_notify
  after update of ability_estimate, cf_handle on users
  for each row
  when (old.ability_estimate is distinct from new.ability_estimate
        or old.cf_handle is distinct from new.cf_handle)
  execute function notify_roster_change();

create or replace function notify_guild_membership_change() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    perform pg_notify('standings', json_build_object(
      'type', 'membership_revoked', 'guild_id', old.guild_id,
      'recipient_id', old.user_id
    )::text);
  end if;
  perform pg_notify('standings', json_build_object(
    'type', 'roster', 'guild_id', coalesce(new.guild_id, old.guild_id),
    'user_id', coalesce(new.user_id, old.user_id)
  )::text);
  return null;
end;
$$ language plpgsql;

drop trigger if exists guild_membership_notify on guild_memberships;
create trigger guild_membership_notify
  after insert or update of role or delete on guild_memberships
  for each row execute function notify_guild_membership_change();

-- The legacy columns exist on upgraded databases. Moving the rows and
-- retiring those columns in the same transaction makes the migration replayable.
do $$
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'users'::regclass and attname = 'guild_id' and not attisdropped
  ) then
    insert into guild_memberships (guild_id, user_id, role, joined_at)
    select guild_id, id, coalesce(guild_role, 'member'), coalesce(guild_joined_at, now())
    from users where guild_id is not null
    on conflict (guild_id, user_id) do nothing;

    alter table users
      drop column guild_id,
      drop column guild_role,
      drop column guild_joined_at;
  end if;
end;
$$;

-- ============================================================================
-- Bullet duels and the battle arena (db/migrations/006_battles.sql).
--
-- Two tournament-style modes on top of the arena. A BULLET duel is a duel
-- with a clock and a ladder of problems: first AC takes the round and scores
-- the problem's rating in points, the next, harder problem opens immediately,
-- the higher total at the bell wins. A BATTLE is a scheduled, host-run
-- tournament: everyone starts at tier 1, a match is one problem at your tier's
-- rating against someone in the same tier, a win climbs a tier, a tie or a
-- loss stays, nobody ever drops; alone at the bottom tier means nobody can
-- ever be paired with you, so you are out, and the last player standing ends
-- it early.
--
-- Everything time-driven lives in arena_sweep(), so the app's lazy per-request
-- sweep and the worker's loop cannot drift apart. The decisions that must be
-- atomic (accept + first round, settle + promote + eliminate) are plpgsql too:
-- sequential statements inside a function see each other, which a
-- data-modifying CTE — one snapshot for the whole statement — does not.
-- Still rating-free: nothing here touches topic_mastery.
-- ============================================================================

-- --- duels: mode ------------------------------------------------------------
alter table duels add column if not exists mode text not null default 'classic'
  check (mode in ('classic', 'bullet'));
-- Classic keeps its 45 minutes; bullet is the challenger's pick (5–30 min).
alter table duels add column if not exists duration_s int not null default 2700;
-- Round k's target is start + step·(k−1), clamped at 3500. Null for classic.
alter table duels add column if not exists bullet_start_rating int
  check (bullet_start_rating between 800 and 2400);
alter table duels add column if not exists bullet_step int
  check (bullet_step in (50, 100, 200));

-- One row per bullet round. Whoever opens a round (bullet_accept for the
-- first, bullet_open_round for the rest) picks its problem and writes the row
-- in the same transaction, so both players always see the same problem at the
-- same moment. `points` is the problem's rating at open, stored once: it is
-- what the round is worth, and the score strip renders exactly this number.
create table if not exists duel_rounds (
  duel_id       bigint not null references duels(id) on delete cascade,
  round_no      int not null check (round_no >= 1),
  problem_id    bigint not null references problem_catalog(id),
  target_rating int not null,
  points        int not null,
  opened_at     timestamptz not null default now(),
  winner_id     bigint references users(id) on delete set null,
  won_at        timestamptz,            -- the judge's clock on the winning AC
  closed_at     timestamptz,            -- null = the round in play
  primary key (duel_id, round_no)
);
-- At most one round in play per duel: the settle/open cycle is idempotent by
-- construction, and a double run cannot open two.
create unique index if not exists duel_rounds_open
  on duel_rounds (duel_id) where closed_at is null;

-- --- battles ----------------------------------------------------------------
create table if not exists battles (
  id               bigserial primary key,
  guild_id         bigint not null references guilds(id) on delete cascade,
  host_id          bigint references users(id) on delete set null,
  name             text not null,
  -- scheduled → active (at starts_at) → closing (at ends_at: no new matches,
  -- the ones running finish on their own clocks) → finished. Cancelled only
  -- by the host, only before the start.
  status           text not null default 'scheduled' check (status in
                     ('scheduled', 'active', 'closing', 'finished', 'cancelled')),
  max_players      int not null check (max_players between 2 and 64),
  -- Tier t plays at tier_base + (t−1)·tier_step.
  tier_base        int not null check (tier_base between 800 and 3000),
  tier_step        int not null default 200 check (tier_step in (100, 200, 300)),
  match_duration_s int not null default 1800,
  duration_s       int not null check (duration_s between 1800 and 28800),
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,   -- starts_at + duration_s, set on insert
  -- Set when it finishes: the last player standing, or the top of the ladder
  -- when the clock ends it.
  champion_id      bigint references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz
);
create index if not exists battles_guild_recent on battles (guild_id, created_at desc);
-- The worker's "when do I next need to wake" lookup.
create index if not exists battles_live
  on battles (starts_at, ends_at) where status in ('scheduled', 'active', 'closing');

-- Declared before battle_players so current_match_id can reference it inline.
create table if not exists battle_matches (
  id                   bigserial primary key,
  battle_id            bigint not null references battles(id) on delete cascade,
  tier                 int not null,
  target_rating        int not null,
  a_id                 bigint not null references users(id) on delete cascade,
  b_id                 bigint not null references users(id) on delete cascade,
  problem_id           bigint not null references problem_catalog(id),
  status               text not null default 'active' check (status in ('active', 'finished')),
  -- 'solve' (first AC; the winner climbs), 'forfeit' (conceded; the other
  -- side climbs), 'timeout' (a tie — both stay, winner_id null).
  finish_reason        text check (finish_reason in ('solve', 'forfeit', 'timeout')),
  winner_id            bigint references users(id) on delete set null,
  started_at           timestamptz not null default now(),
  deadline_at          timestamptz not null,
  finished_at          timestamptz,
  winning_submitted_at timestamptz,
  check (a_id <> b_id)
);
create index if not exists battle_matches_battle on battle_matches (battle_id, started_at desc);
-- Belt-and-braces for "one active match per player"; the real guard is the
-- state-checked update in the matchmaker (worker/arena.py).
create unique index if not exists battle_matches_open_a
  on battle_matches (a_id) where status = 'active';
create unique index if not exists battle_matches_open_b
  on battle_matches (b_id) where status = 'active';

create table if not exists battle_players (
  battle_id        bigint not null references battles(id) on delete cascade,
  user_id          bigint not null references users(id) on delete cascade,
  tier             int not null default 1 check (tier >= 1),   -- never goes down
  wins             int not null default 0,
  losses           int not null default 0,
  draws            int not null default 0,
  -- idle: between matches. queued: waiting for someone in the same tier.
  -- matched: in a match. eliminated: alone at the bottom tier — spectating.
  state            text not null default 'idle' check (state in
                     ('idle', 'queued', 'matched', 'eliminated')),
  queued_at        timestamptz,
  current_match_id bigint references battle_matches(id) on delete set null,
  -- The matchmaker found no unseen problem for this pair; shown as the reason
  -- someone is still queued. Cleared on re-queue and on settle.
  pick_failed_at   timestamptz,
  eliminated_at    timestamptz,
  joined_at        timestamptz not null default now(),
  primary key (battle_id, user_id),
  check ((state = 'matched') = (current_match_id is not null)),
  check (state <> 'queued' or queued_at is not null),
  check ((state = 'eliminated') = (eliminated_at is not null))
);

-- --- the problem picker, shared by every mode -------------------------------
-- A rated CF problem near `target`, untouched by every player in `player_ids`
-- (any submission counts as seen — half-solving a problem last month is
-- exactly the head start a race can't have), not in `exclude_ids`, widening
-- the band until something matches. Null only when the catalog is exhausted.
create or replace function arena_pick_problem(
  player_ids bigint[], target int, exclude_ids bigint[] default '{}'
) returns bigint language plpgsql as $$
declare
  band int;
  pick bigint;
begin
  foreach band in array array[150, 300, 600, 3500] loop
    select p.id into pick
      from problem_catalog p
     where p.source = 'cf' and p.active and p.contest_id is not null
       and p.rating between target - band and target + band
       and not (p.id = any (coalesce(exclude_ids, '{}')))
       and not exists (select 1 from submissions s
                        where s.problem_id = p.id and s.user_id = any (player_ids))
     order by random() limit 1;
    if pick is not null then
      return pick;
    end if;
  end loop;
  return null;
end $$;

-- --- bullet -----------------------------------------------------------------
-- Accept a bullet challenge: pick round one, start the clock, open the round —
-- one transaction, so the loser of a two-clicks race sees a started duel and
-- no duel is ever active with nothing to solve. Returns null when there is no
-- such pending challenge for this opponent, 0 when no unseen problem exists at
-- the chosen start (nothing changed; the challenge stays pending), 1 on start.
create or replace function bullet_accept(did bigint, uid bigint) returns int
language plpgsql as $$
declare
  d   duels%rowtype;
  pid bigint;
  pts int;
begin
  select * into d from duels
   where id = did and status = 'pending' and mode = 'bullet' and opponent_id = uid
     and expires_at > now()
   for update;
  if not found then
    return null;
  end if;
  pid := arena_pick_problem(array[d.challenger_id, d.opponent_id], d.bullet_start_rating, '{}');
  if pid is null then
    return 0;
  end if;
  select coalesce(rating, d.bullet_start_rating) into pts from problem_catalog where id = pid;
  update duels set status = 'active', started_at = now(),
         deadline_at = now() + make_interval(secs => duration_s)
   where id = did;
  insert into duel_rounds (duel_id, round_no, problem_id, target_rating, points)
  values (did, 1, pid, d.bullet_start_rating, pts);
  return 1;
end $$;

-- Open the next round of an active bullet duel that has none in play.
-- Returns the new round number; 0 when the catalog has nothing left for this
-- pair (the caller ends the duel on points); null when there is nothing to do
-- (not an active bullet duel, or a round is already open).
create or replace function bullet_open_round(did bigint) returns int
language plpgsql as $$
declare
  d   duels%rowtype;
  n   int;
  tgt int;
  pid bigint;
  pts int;
begin
  select * into d from duels
   where id = did and status = 'active' and mode = 'bullet'
   for update;
  if not found then
    return null;
  end if;
  if exists (select 1 from duel_rounds where duel_id = did and closed_at is null) then
    return null;
  end if;
  select coalesce(max(round_no), 0) + 1 into n from duel_rounds where duel_id = did;
  tgt := least(3500, d.bullet_start_rating + d.bullet_step * (n - 1));
  pid := arena_pick_problem(
    array[d.challenger_id, d.opponent_id], tgt,
    coalesce((select array_agg(problem_id) from duel_rounds where duel_id = did), '{}'));
  if pid is null then
    return 0;
  end if;
  select coalesce(rating, tgt) into pts from problem_catalog where id = pid;
  insert into duel_rounds (duel_id, round_no, problem_id, target_rating, points)
  values (did, n, pid, tgt, pts);
  return n;
end $$;

-- The bell: the higher points total wins, equal is a draw. Also used when the
-- catalog runs dry mid-duel. finish_reason stays 'timeout' — the UI reads the
-- meaning through mode — so the duels check constraint needs no change.
create or replace function bullet_finish(did bigint) returns void
language plpgsql as $$
begin
  update duels d
     set status = 'finished', finish_reason = 'timeout', finished_at = now(),
         winner_id = case when s.cp > s.op then d.challenger_id
                          when s.op > s.cp then d.opponent_id end
    from (select d2.id,
                 coalesce(sum(r.points) filter (where r.winner_id = d2.challenger_id), 0) as cp,
                 coalesce(sum(r.points) filter (where r.winner_id = d2.opponent_id), 0) as op
            from duels d2
            left join duel_rounds r on r.duel_id = d2.id
           where d2.id = did
           group by d2.id) s
   where d.id = s.id and d.status = 'active' and d.mode = 'bullet';
  if found then
    -- The round in play closes unwon.
    update duel_rounds set closed_at = now() where duel_id = did and closed_at is null;
  end if;
end $$;

-- --- battles ----------------------------------------------------------------
-- The knockout rule. Among the players still in, whoever is alone at the
-- lowest tier can never be paired again — nobody below to climb up to them —
-- so they are out. Looped, because removing them can leave the next tier's
-- loner in the same position. That loner is always someone who LOST their
-- way there, never the winner who just climbed: occupied tiers are always
-- contiguous from the bottom (a tier only empties when its last player is
-- eliminated, which needs everything below it empty already — the last
-- player at a tier can't leave by climbing, since a climb leaves its loser
-- behind), so a fresh winner either finds the loser of an earlier match
-- waiting at the new tier or is the last player standing. A matched player
-- always has a same-tier opponent, so the state guard is only defensive.
-- One player left ends it.
create or replace function battle_eliminate(bid bigint) returns void
language plpgsql as $$
declare
  b         battles%rowtype;
  remaining int;
  bottom    int;
  at_bottom int;
  loner     bigint;
begin
  select * into b from battles where id = bid for update;
  if not found or b.status not in ('active', 'closing') then
    return;
  end if;
  loop
    select count(*), min(tier) into remaining, bottom
      from battle_players where battle_id = bid and state <> 'eliminated';
    exit when remaining <= 1;
    select count(*), min(user_id) into at_bottom, loner
      from battle_players
     where battle_id = bid and state <> 'eliminated' and tier = bottom
       and state in ('idle', 'queued');
    exit when at_bottom <> 1
      or (select count(*) from battle_players
           where battle_id = bid and state <> 'eliminated' and tier = bottom) <> 1;
    update battle_players
       set state = 'eliminated', eliminated_at = now(), queued_at = null,
           pick_failed_at = null
     where battle_id = bid and user_id = loner;
  end loop;
  if remaining <= 1 then
    update battles
       set status = 'finished', finished_at = now(),
           champion_id = (select user_id from battle_players
                           where battle_id = bid and state <> 'eliminated' limit 1)
     where id = bid and status in ('active', 'closing');
  end if;
end $$;

-- Finish a match and apply its result. Guarded: only an active match
-- finishes, and only its two current players are touched. winner null = tie
-- (both stay). Returns false when there was nothing to do.
create or replace function battle_settle_match(
  mid bigint, reason text, winner bigint, won_at timestamptz default null
) returns boolean language plpgsql as $$
declare
  m battle_matches%rowtype;
begin
  update battle_matches
     set status = 'finished', finish_reason = reason, winner_id = winner,
         winning_submitted_at = won_at, finished_at = now()
   where id = mid and status = 'active'
   returning * into m;
  if not found then
    return false;
  end if;
  update battle_players p
     set state = 'idle', current_match_id = null, queued_at = null, pick_failed_at = null,
         tier   = p.tier   + case when winner is not null and p.user_id = winner then 1 else 0 end,
         wins   = p.wins   + case when winner is not null and p.user_id = winner then 1 else 0 end,
         losses = p.losses + case when winner is not null and p.user_id <> winner then 1 else 0 end,
         draws  = p.draws  + case when winner is null then 1 else 0 end
   where p.battle_id = m.battle_id and p.user_id in (m.a_id, m.b_id)
     and p.current_match_id = mid;
  perform battle_eliminate(m.battle_id);
  return true;
end $$;

-- A submission takes a few seconds to reach us, so a race isn't over the moment
-- its clock is.
create or replace function bell_grace() returns interval language sql immutable as
$$ select interval '15 seconds' $$;

-- --- every clock-driven transition, in one place ----------------------------
-- The app calls arena_sweep(<guild>) before its arena reads and writes; the
-- worker calls arena_sweep(null) each pass. Idempotent, in dependency order,
-- and one round trip instead of ten. A dead worker degrades to "solves
-- detected late", never to a clock that looks alive forever.
create or replace function arena_sweep(gid bigint default null) returns void
language plpgsql as $$
begin
  -- duels
  update duels set status = 'expired'
   where (gid is null or guild_id = gid) and status = 'pending' and expires_at < now();
  update team_duels set status = 'expired'
   where (gid is null or guild_id = gid) and status = 'pending' and expires_at < now();

  -- Solves first, so one we already hold beats the bell. Then the clocks that ran
  -- out, except where a submission sent in time could still decide it.
  perform arena_settle(gid);
  update duels d set status = 'finished', finish_reason = 'timeout', finished_at = now()
   where (gid is null or guild_id = gid) and status = 'active' and mode = 'classic'
     and deadline_at + bell_grace() <= now()
     and not exists (select from race_evidence e where e.kind = 'duel' and e.id = d.id);
  perform bullet_finish(id) from duels d
   where (gid is null or guild_id = gid) and status = 'active' and mode = 'bullet'
     and deadline_at + bell_grace() <= now()
     and not exists (select from race_evidence e where e.kind = 'bullet' and e.id = d.id);
  perform team_duel_finish(id, 'timeout') from team_duels d
   where (gid is null or guild_id = gid) and status = 'active'
     and deadline_at + bell_grace() <= now()
     and not exists (select from race_evidence e where e.kind = 'team' and e.id = d.id);

  -- contests
  update guild_contests set status = 'finished', finished_at = now()
   where (gid is null or guild_id = gid) and status = 'active' and ends_at < now();

  -- battles: the start. Fewer than two players is not a tournament.
  update battles b set status = 'cancelled'
   where (gid is null or b.guild_id = gid) and b.status = 'scheduled' and b.starts_at <= now()
     and (select count(*) from battle_players p where p.battle_id = b.id) < 2;
  -- Everyone is queued in join order, so round one pairs by who joined first.
  update battle_players p set state = 'queued', queued_at = p.joined_at
    from battles b
   where b.id = p.battle_id and (gid is null or b.guild_id = gid)
     and b.status = 'scheduled' and b.starts_at <= now() and p.state = 'idle';
  update battles set status = 'active', started_at = now()
   where (gid is null or guild_id = gid) and status = 'scheduled' and starts_at <= now();

  -- battles: the bell. No new matches; the ones running finish on their own.
  update battles set status = 'closing'
   where (gid is null or guild_id = gid) and status = 'active' and ends_at <= now();

  -- a match clock ran out: a tie, both stay
  perform battle_settle_match(m.id, 'timeout', null)
     from battle_matches m
     join battles b on b.id = m.battle_id
    where (gid is null or b.guild_id = gid) and m.status = 'active'
      and m.deadline_at + bell_grace() <= now()
      and not exists (select from race_evidence e where e.kind = 'match' and e.id = m.id);

  -- nobody waits in a queue that will never be paired again
  update battle_players p set state = 'idle', queued_at = null, pick_failed_at = null
    from battles b
   where b.id = p.battle_id and (gid is null or b.guild_id = gid)
     and p.state = 'queued' and b.status <> 'active';

  -- closing with nothing running: done, and the ladder's top is the champion
  update battles b
     set status = 'finished', finished_at = now(),
         champion_id = (select p.user_id from battle_players p
                         where p.battle_id = b.id
                         order by (p.state <> 'eliminated') desc, p.tier desc,
                                  p.wins desc, p.losses asc, p.joined_at asc
                         limit 1)
   where (gid is null or b.guild_id = gid) and b.status = 'closing'
     and not exists (select 1 from battle_matches m
                      where m.battle_id = b.id and m.status = 'active');
end $$;

-- --- real-time --------------------------------------------------------------
-- Same pipe as everything else: writers NOTIFY on 'standings', the
-- guild-scoped stream fans out, clients refetch and diff.

create or replace function notify_battle_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'battle', 'guild_id', new.guild_id, 'battle_id', new.id,
    'status', new.status
  )::text);
  return new;
end;
$$ language plpgsql;

drop trigger if exists battles_notify on battles;
create trigger battles_notify
  after insert or update on battles
  for each row execute function notify_battle_change();

-- Roster and match rows carry no guild id; look it up. `status` names which
-- sub-object moved.
create or replace function notify_battle_child_change() returns trigger as $$
declare
  bid bigint;
  gid bigint;
begin
  bid := coalesce(new.battle_id, old.battle_id);
  select guild_id into gid from battles where id = bid;
  if gid is not null then
    perform pg_notify('standings', json_build_object(
      'type', 'battle', 'guild_id', gid, 'battle_id', bid,
      'status', case tg_table_name when 'battle_players' then 'players' else 'match' end
    )::text);
  end if;
  return coalesce(new, old);
end;
$$ language plpgsql;

drop trigger if exists battle_players_notify on battle_players;
create trigger battle_players_notify
  after insert or update or delete on battle_players
  for each row execute function notify_battle_child_change();

drop trigger if exists battle_matches_notify on battle_matches;
create trigger battle_matches_notify
  after insert or update on battle_matches
  for each row execute function notify_battle_child_change();

-- A round opening or closing rides the existing 'duel' event.
create or replace function notify_duel_round_change() returns trigger as $$
declare
  gid bigint;
begin
  select guild_id into gid from duels where id = new.duel_id;
  if gid is not null then
    perform pg_notify('standings', json_build_object(
      'type', 'duel', 'guild_id', gid, 'duel_id', new.duel_id, 'status', 'round'
    )::text);
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists duel_rounds_notify on duel_rounds;
create trigger duel_rounds_notify
  after insert or update on duel_rounds
  for each row execute function notify_duel_round_change();

-- ============================================================================
-- The inbox (db/migrations/007_inbox.sql).
--
-- One row per (recipient, duel, kind), written by a trigger on duels so every
-- transition — the app's, the worker's, arena_sweep()'s — produces it. The
-- header bell, the top-right popup and the shown-on-login challenge all read
-- from here; the live stream carries `recipient_id` so only that person's
-- tab is told. Round wins are not rows: they are transient, in the room.
-- ============================================================================

create table if not exists notifications (
  id         bigserial primary key,
  user_id    bigint not null references users(id) on delete cascade,   -- the recipient
  guild_id   bigint not null references guilds(id) on delete cascade,
  kind       text not null check (kind in
               ('duel_challenge', 'duel_accepted', 'duel_declined',
                'duel_expired', 'duel_finished')),
  duel_id    bigint references duels(id) on delete cascade,
  actor_id   bigint references users(id) on delete set null,
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  seen_at    timestamptz,   -- a tab displayed it (popup or bell list)
  read_at    timestamptz    -- acted on, dismissed, or listed and closed
);
create index if not exists notifications_user_recent
  on notifications (user_id, id desc);
create index if not exists notifications_user_unread
  on notifications (user_id) where read_at is null;
-- One row per (recipient, duel, kind): a transition that fires twice (a
-- double-clicked accept, the sweep running in the app and the worker at
-- once) inserts nothing the second time.
create unique index if not exists notifications_duel_once
  on notifications (user_id, duel_id, kind) where duel_id is not null;

-- Any inbox row, from any future writer, is announced the same way.
create or replace function notify_inbox_row() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'inbox', 'guild_id', new.guild_id, 'recipient_id', new.user_id,
    'id', new.id, 'kind', new.kind, 'duel_id', new.duel_id
  )::text);
  return new;
end;
$$ language plpgsql;

drop trigger if exists notifications_notify on notifications;
create trigger notifications_notify
  after insert on notifications
  for each row execute function notify_inbox_row();

-- Which rows a duel produces. Cancelled writes nothing: the opponent's
-- challenge row reads its live status off duels, so "withdrawn" shows up
-- without a second row saying so.
create or replace function duel_inbox() returns trigger as $$
declare
  pts jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    if new.status = 'pending' then
      insert into notifications (user_id, guild_id, kind, duel_id, actor_id, payload)
      values (new.opponent_id, new.guild_id, 'duel_challenge', new.id, new.challenger_id,
              jsonb_build_object('mode', new.mode, 'duration_s', new.duration_s,
                                 'bullet_start_rating', new.bullet_start_rating,
                                 'bullet_step', new.bullet_step))
      on conflict do nothing;
    end if;
    return new;
  end if;

  if old.status = 'pending' and new.status = 'active' then
    insert into notifications (user_id, guild_id, kind, duel_id, actor_id, payload)
    values (new.challenger_id, new.guild_id, 'duel_accepted', new.id, new.opponent_id,
            jsonb_build_object('mode', new.mode))
    on conflict do nothing;
  elsif old.status = 'pending' and new.status = 'declined' then
    insert into notifications (user_id, guild_id, kind, duel_id, actor_id, payload)
    values (new.challenger_id, new.guild_id, 'duel_declined', new.id, new.opponent_id,
            jsonb_build_object('mode', new.mode))
    on conflict do nothing;
  elsif old.status = 'pending' and new.status = 'expired' then
    insert into notifications (user_id, guild_id, kind, duel_id, actor_id, payload)
    values (new.challenger_id, new.guild_id, 'duel_expired', new.id, null,
            jsonb_build_object('mode', new.mode))
    on conflict do nothing;
  elsif old.status = 'active' and new.status = 'finished' then
    -- winner_id and finish_reason are set in the same statement as the
    -- status everywhere (forfeit, settle, bullet_finish), so new.* is final.
    if new.mode = 'bullet' then
      select jsonb_build_object(
        'challenger_points',
          coalesce(sum(points) filter (where winner_id = new.challenger_id), 0),
        'opponent_points',
          coalesce(sum(points) filter (where winner_id = new.opponent_id), 0))
      into pts from duel_rounds where duel_id = new.id;
    end if;
    insert into notifications (user_id, guild_id, kind, duel_id, actor_id, payload)
    select u, new.guild_id, 'duel_finished', new.id, new.winner_id,
           jsonb_build_object('mode', new.mode, 'winner_id', new.winner_id,
                              'finish_reason', new.finish_reason) || pts
      from unnest(array[new.challenger_id, new.opponent_id]) as u
    on conflict do nothing;
  end if;
  return new;
end;
$$ language plpgsql;

-- Two triggers, one function: OLD cannot appear in an INSERT trigger's WHEN.
drop trigger if exists duels_inbox_insert on duels;
create trigger duels_inbox_insert
  after insert on duels
  for each row execute function duel_inbox();

drop trigger if exists duels_inbox_update on duels;
create trigger duels_inbox_update
  after update of status on duels
  for each row when (old.status is distinct from new.status)
  execute function duel_inbox();
-- Bootcamp team identity survives roster changes. Active seats are guild-scoped.
create table if not exists camp_teams (
  id bigserial primary key,
  guild_id bigint not null references guilds on delete cascade,
  name text not null check (length(name) between 2 and 48),
  archived boolean not null default false,
  unique (guild_id,id)
);
create unique index if not exists camp_names on camp_teams(guild_id,lower(name)) where not archived;
create table if not exists camp_seats (
  guild_id bigint not null,
  team_id bigint not null,
  user_id bigint not null,
  joined_at timestamptz not null default clock_timestamp(),
  seat smallint not null check (seat between 1 and 3),
  primary key(guild_id,user_id),
  unique(team_id,seat),
  foreign key(guild_id,team_id) references camp_teams(guild_id,id) on delete cascade,
  foreign key(guild_id,user_id) references guild_memberships on delete cascade
);
create or replace view camp_rosters as
  select s.*, row_number() over(partition by team_id order by s.joined_at,s.user_id)=1 as captain
  from camp_seats s;

create table if not exists camp_invites (
  id bigserial primary key,
  guild_id bigint not null,
  team_id bigint not null,
  user_id bigint not null,
  sender bigint not null references users,
  expires timestamptz not null default now()+interval '7 days',
  unique(team_id,user_id),
  foreign key(guild_id,team_id) references camp_teams(guild_id,id) on delete cascade,
  foreign key(guild_id,user_id) references guild_memberships on delete cascade
);
-- One link per team that adds whoever opens it to the guild and the team. An
-- ended link keeps its row, so its page can still say which team it was for.
create table if not exists camp_team_links (
  team_id bigint primary key references camp_teams on delete cascade,
  code text unique not null,
  expires timestamptz not null default now()+interval '7 days'
);
create table if not exists camp_rounds (
  id bigserial primary key,
  guild_id bigint not null references guilds on delete cascade,
  title text not null,
  mode text not null check(mode in ('sprint','marathon','icpc','solo')),
  judge text not null check(judge in ('cf','kattis')),
  starts timestamptz not null,
  ends timestamptz not null check (ends>starts),
  topics text[] not null default '{}',
  repeat_weekly boolean not null default false,
  previous bigint unique references camp_rounds,
  created_by bigint not null references users,
  cancelled boolean not null default false
);
-- The difficulty a sprint draws from. Null means no limit on that side.
alter table camp_rounds add column if not exists min_rating int;
alter table camp_rounds add column if not exists max_rating int;
create index if not exists camp_schedule on camp_rounds(guild_id, starts desc);
create table if not exists camp_problems (
  round_id bigint references camp_rounds on delete cascade,
  problem_id bigint references problem_catalog,
  pos int not null,
  topic text not null,
  primary key(round_id,problem_id),
  unique(round_id,pos)
);
create table if not exists camp_assignments (
  id bigserial primary key,
  round_id bigint not null references camp_rounds on delete cascade,
  title text not null,
  due timestamptz not null,
  created_by bigint not null references users,
  problems bigint[] not null
);
create index if not exists camp_work on camp_assignments(round_id);
create table if not exists camp_audit (
  id bigserial primary key,
  guild_id bigint not null references guilds on delete cascade,
  actor bigint not null references users,
  action text not null,
  subject bigint not null references users,
  reason text not null,
  created timestamptz not null default now()
);
create index if not exists camp_audit_recent on camp_audit(guild_id,id desc);
create table if not exists camp_entries (
  id bigserial primary key,
  round_id bigint not null references camp_rounds on delete cascade,
  team_id bigint references camp_teams,
  name text not null,
  unique(round_id,team_id),
  unique(round_id,id)
);
-- No longer written. camp_players.since replaced it.
alter table camp_entries add column if not exists since timestamptz;
create table if not exists camp_players (
  round_id bigint not null,
  entry_id bigint not null,
  user_id bigint not null references users,
  handle text,
  name text not null,
  primary key(round_id,user_id),
  foreign key(round_id,entry_id) references camp_entries(round_id,id) on delete cascade
);
create index if not exists camp_players_user on camp_players(user_id,round_id);
-- Marathons and 5-hour rounds need no registration: a team enters with its first
-- submission, and can grow to three during the round. This is when the player
-- joined the team, and earlier submissions do not count. Null in sprints.
alter table camp_players add column if not exists since timestamptz;
create table if not exists camp_attempts (
  round_id bigint not null,
  entry_id bigint not null,
  user_id bigint not null,
  problem_id bigint not null,
  external_id bigint not null,
  sent timestamptz not null,
  verdict text not null,
  primary key(round_id,external_id),
  foreign key(round_id,problem_id) references camp_problems on delete cascade,
  foreign key(round_id,entry_id) references camp_entries(round_id,id) on delete cascade
);
create index if not exists camp_scoring on camp_attempts(round_id,entry_id,problem_id,sent);
-- Still being judged. Few, and looked up by submission.
create index if not exists camp_attempts_judging on camp_attempts(external_id) where verdict='TESTING';

create or replace function camp_departure() returns trigger language plpgsql as $$
begin
  delete from camp_invites where team_id=old.team_id;
  update camp_team_links set expires='-infinity' where team_id=old.team_id;
  delete from camp_entries e using camp_rounds r where e.team_id=old.team_id
    and r.id=e.round_id and r.starts>now();
  update camp_teams set archived=true where id=old.team_id
    and not exists(select from camp_seats where team_id=old.team_id);
  return old;
end $$;
drop trigger if exists camp_departure on camp_seats;
create trigger camp_departure after delete on camp_seats for each row execute function camp_departure();

-- A full team's link ends for good, however the last seat was filled. A seat
-- that opens later needs a new link.
create or replace function camp_team_filled() returns trigger language plpgsql as $$
begin
  update camp_team_links set expires='-infinity' where team_id=new.team_id
    and (select count(*) from camp_seats where team_id=new.team_id)>=3;
  return new;
end $$;
drop trigger if exists camp_team_filled on camp_seats;
create trigger camp_team_filled after insert on camp_seats for each row execute function camp_team_filled();

create or replace function camp_leave_guild() returns trigger language plpgsql as $$
begin
  delete from camp_entries e using camp_players p,camp_rounds r
    where p.entry_id=e.id and p.user_id=old.user_id and r.guild_id=old.guild_id
      and r.id=e.round_id and r.starts>now();
  return old;
end $$;
drop trigger if exists camp_leave_guild on guild_memberships;
create trigger camp_leave_guild after delete on guild_memberships for each row execute function camp_leave_guild();

-- May this member enter with a submission sent at this moment?
create or replace function camp_eligible(rid bigint, uid bigint, sent timestamptz)
returns boolean language sql stable as $$
  select exists(
    select from camp_rounds r
    join guild_memberships m on m.guild_id=r.guild_id and m.user_id=uid and m.joined_at<=sent
    -- Kattis rounds too: the draw can only skip what it can see each player has tried.
    join users u on u.id=uid and u.cf_handle is not null
    where r.id=rid and r.mode<>'sprint' and not r.cancelled
      and sent>=r.starts and sent<r.ends and now()<r.ends+interval '2 hours'
      and not exists(select from camp_players p where p.round_id=rid and p.user_id=uid)
      and (r.mode='solo' or exists(
        select from camp_seats s
        where s.guild_id=r.guild_id and s.user_id=uid and s.joined_at<=sent
          -- Three players per team per round. Leaving the team doesn't free a spot.
          and (select count(*) from camp_entries e join camp_players p on p.entry_id=e.id
               where e.round_id=rid and e.team_id=s.team_id)<3)))
$$;

-- Enter the member's team, or the member alone. Someone who joined, or linked
-- Codeforces, after their team entered is added to it. Does nothing if they cannot enter.
create or replace function camp_enter(rid bigint, uid bigint, sent timestamptz)
returns void language plpgsql as $$
declare
  r camp_rounds;
  tid bigint;
  eid bigint;
  late boolean;
begin
  -- Entered without a handle, before one was required.
  update camp_players p set handle=u.cf_handle from users u
    where p.round_id=rid and p.user_id=uid and p.handle is null
      and u.id=uid and u.cf_handle is not null;
  if not camp_eligible(rid,uid,sent) then return; end if;
  -- Hold the rosters still, then let one entry in at a time and look again.
  perform from camp_rounds c join guilds g on g.id=c.guild_id where c.id=rid for key share of g;
  select * into r from camp_rounds where id=rid for no key update;
  if not camp_eligible(rid,uid,sent) then return; end if;
  if r.mode<>'solo' then
    select team_id into tid from camp_seats where guild_id=r.guild_id and user_id=uid;
  end if;
  select id into eid from camp_entries where round_id=rid and team_id=tid;
  late := eid is not null;
  if not late then
    insert into camp_entries(round_id,team_id,name)
      select rid,tid,coalesce((select name from camp_teams where id=tid),
        u.display_name,u.github_login,u.cf_handle,'Member '||uid)
      from users u where u.id=uid returning id into eid;
  end if;
  insert into camp_players(round_id,entry_id,user_id,handle,name,since)
    select rid,eid,u.id,u.cf_handle,coalesce(u.display_name,u.github_login,u.cf_handle,'Member '||u.id),
      (select joined_at from camp_seats where team_id=tid and user_id=u.id)
    from users u
    where (u.id=uid or not late and u.cf_handle is not null
        and u.id in (select user_id from camp_seats where team_id=tid))
      -- Someone who already competed for another team stays with it this round.
      and not exists(select from camp_players p where p.round_id=rid and p.user_id=u.id);
end $$;

-- Count one Codeforces submission in the rounds it belongs to.
create or replace function camp_count(s submissions) returns void language plpgsql as $$
begin
  -- The date check keeps a first sync of years of history cheap.
  if s.submitted_at>now()-interval '8 days' then
    perform camp_enter(r.id,s.user_id,s.submitted_at)
      from guild_memberships m join camp_rounds r on r.guild_id=m.guild_id
      join camp_problems cp on cp.round_id=r.id and cp.problem_id=s.problem_id
      where m.user_id=s.user_id and r.judge='cf' and r.mode<>'sprint' and not r.cancelled
        and s.submitted_at>=r.starts and s.submitted_at<r.ends;
  end if;
  -- The result of one that already counts is taken whenever it comes, however long
  -- Codeforces needed. The time limit below is for ones not seen before, and for
  -- changed results.
  if s.verdict<>'TESTING' then
    update camp_attempts a set verdict=s.verdict from camp_rounds r
      where r.id=a.round_id and r.judge='cf' and a.verdict='TESTING'
        and a.external_id=s.external_submission_id and a.user_id=s.user_id;
  end if;
  insert into camp_attempts(round_id,entry_id,user_id,problem_id,external_id,sent,verdict)
  select r.id,p.entry_id,p.user_id,s.problem_id,s.external_submission_id,s.submitted_at,coalesce(s.verdict,'TESTING')
    from camp_players p join camp_rounds r on r.id=p.round_id
    join camp_problems cp on cp.round_id=r.id and cp.problem_id=s.problem_id
    join users u on u.id=p.user_id and lower(u.cf_handle)=lower(p.handle)
    join guild_memberships gm on gm.user_id=p.user_id and gm.guild_id=r.guild_id
    where p.user_id=s.user_id and r.judge='cf' and not r.cancelled
      and s.submitted_at>=greatest(r.starts,gm.joined_at,p.since)
      and s.submitted_at<r.ends+interval '7 days'
      and (s.submitted_at>=r.ends or now()<r.ends+interval '2 hours')
  on conflict(round_id,external_id) do update set verdict=excluded.verdict
    where camp_attempts.verdict is distinct from excluded.verdict
      and camp_attempts.user_id=excluded.user_id;
end $$;

-- Snapshot eligible evidence as it arrives. CF rejudgments can change the first solve.
create or replace function camp_cf_result() returns trigger language plpgsql as $$
begin
  if new.source <> 'cf_api' or new.problem_id is null then return new; end if;
  if tg_op='UPDATE' and old.verdict is not distinct from new.verdict then return new; end if;
  perform camp_count(new);
  return new;
end $$;
drop trigger if exists camp_cf_result on submissions;
create trigger camp_cf_result after insert or update of verdict on submissions
  for each row execute function camp_cf_result();

create or replace function camp_notify_result() returns trigger language plpgsql as $$
begin
  perform pg_notify('standings',json_build_object('type','camp','guild_id',guild_id)::text)
    from camp_rounds where id=new.round_id;
  return new;
end $$;
drop trigger if exists camp_notify on camp_attempts;
create trigger camp_notify after insert or update on camp_attempts for each row execute function camp_notify_result();

-- ============================================================================
-- Team duels (db/migrations/016_team_duels.sql).
--
-- Two Bootcamp teams race each other, in the same two modes as a duel between
-- two people. They have their own tables because a side is a team, not a user.
-- A classic duel is a ladder with one round, so both modes share the rounds
-- table and one way to settle.
--
-- They block nothing and nothing blocks them: someone can be in a team duel and
-- any other race at once. They also stay out of the league and out of mastery.
-- ============================================================================

create table if not exists team_duels (
  id              bigserial primary key,
  guild_id        bigint not null references guilds(id) on delete cascade,
  challenger_team bigint not null,
  opponent_team   bigint not null,
  mode            text not null default 'classic' check (mode in ('classic', 'bullet')),
  status          text not null default 'pending' check (status in
                    ('pending', 'declined', 'cancelled', 'expired', 'active', 'finished')),
  duration_s      int not null default 2700,
  bullet_start_rating int check (bullet_start_rating between 800 and 2400),
  bullet_step     int check (bullet_step in (50, 100, 200)),
  challenged_by   bigint references users(id) on delete set null,
  -- Who last answered, withdrew or conceded for their team.
  acted_by        bigint references users(id) on delete set null,
  winner_team     bigint,   -- null once finished = a draw
  finish_reason   text check (finish_reason in ('solve', 'forfeit', 'timeout')),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '24 hours',
  started_at      timestamptz,
  deadline_at     timestamptz,
  finished_at     timestamptz,
  check (challenger_team <> opponent_team),
  check (winner_team in (challenger_team, opponent_team)),
  check (mode = 'classic' or (bullet_start_rating is not null and bullet_step is not null)),
  foreign key (guild_id, challenger_team) references camp_teams(guild_id, id) on delete cascade,
  foreign key (guild_id, opponent_team) references camp_teams(guild_id, id) on delete cascade
);
create index if not exists team_duels_guild on team_duels (guild_id, id desc);
create index if not exists team_duels_open on team_duels (status) where status in ('pending', 'active');
-- Two teammates pressing Challenge at once send one challenge. Anything that
-- differs, such as the other mode or another clock, is a challenge of its own.
create unique index if not exists team_duels_same_challenge on team_duels
  (challenger_team, opponent_team, mode, duration_s,
   coalesce(bullet_start_rating, 0), coalesce(bullet_step, 0))
  where status = 'pending';

-- Who is playing, saved when the duel starts. Roster changes don't alter it.
create table if not exists team_duel_players (
  duel_id bigint not null references team_duels(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  team_id bigint not null,
  primary key (duel_id, user_id)
);
create index if not exists team_duel_players_user on team_duel_players (user_id);

create table if not exists team_duel_rounds (
  duel_id       bigint not null references team_duels(id) on delete cascade,
  round_no      int not null,
  problem_id    bigint not null references problem_catalog(id),
  target_rating int not null,
  points        int not null,
  opened_at     timestamptz not null default now(),
  winner_team   bigint,
  winner_id     bigint references users(id) on delete set null,   -- who solved it
  won_at        timestamptz,                                      -- the judge's clock
  closed_at     timestamptz,
  primary key (duel_id, round_no)
);
create unique index if not exists team_duel_rounds_one_open
  on team_duel_rounds (duel_id) where closed_at is null;
create index if not exists team_duel_rounds_problem on team_duel_rounds (problem_id);

-- Open the next round for the saved players. The caller holds the duel's lock.
-- Returns false when no problem is left that none of them has submitted to.
create or replace function team_duel_open_round(did bigint) returns boolean
language plpgsql as $$
declare
  d       team_duels%rowtype;
  players bigint[];
  used    bigint[];
  tgt     int;
  pid     bigint;
begin
  select * into strict d from team_duels where id = did;
  select array_agg(p.user_id), least(3000, greatest(800, avg(coalesce(u.cf_rating, 1200))))::int
    into players, tgt
    from team_duel_players p join users u on u.id = p.user_id where p.duel_id = did;
  select coalesce(array_agg(problem_id), '{}') into used from team_duel_rounds where duel_id = did;
  if d.mode = 'bullet' then
    tgt := least(3500, d.bullet_start_rating + d.bullet_step * cardinality(used));
  end if;
  pid := arena_pick_problem(players, tgt, used);
  if pid is null then
    return false;
  end if;
  insert into team_duel_rounds (duel_id, round_no, problem_id, target_rating, points)
    select did, cardinality(used) + 1, pid, tgt, coalesce(rating, tgt)
      from problem_catalog where id = pid;
  return true;
end $$;

-- Accept a challenge: save who is playing, pick the problem, start the clock.
-- One transaction, so two teammates accepting at once start one duel.
-- Returns 'started', or why not, with the challenge left as it was.
create or replace function team_duel_accept(did bigint, uid bigint) returns text
language plpgsql as $$
declare
  d      team_duels%rowtype;
  reason text;
begin
  select * into d from team_duels
   where id = did and status = 'pending' and expires_at > now() for update;
  if not found then
    return 'gone';
  end if;
  if not exists (select from camp_seats where team_id = d.opponent_team and user_id = uid) then
    return 'not_yours';
  end if;
  insert into team_duel_players (duel_id, user_id, team_id)
    select did, user_id, team_id from camp_seats
     where team_id in (d.challenger_team, d.opponent_team);
  if (select count(distinct p.team_id) from team_duel_players p join users u on u.id = p.user_id
       where p.duel_id = did and u.cf_handle is not null) < 2 then
    reason := 'unlinked';
  elsif not team_duel_open_round(did) then
    reason := 'no_problem';
  end if;
  if reason is not null then
    delete from team_duel_players where duel_id = did;
    return reason;
  end if;
  update team_duels
     set status = 'active', acted_by = uid, started_at = now(),
         deadline_at = now() + make_interval(secs => duration_s)
   where id = did;
  return 'started';
end $$;

-- End a live duel. Most points wins, equal is a draw. Classic has one round to
-- take, so there it means whoever solved it.
create or replace function team_duel_finish(did bigint, reason text) returns void
language plpgsql as $$
begin
  perform from team_duels where id = did and status = 'active' for update;
  if not found then
    return;
  end if;
  update team_duel_rounds set closed_at = now() where duel_id = did and closed_at is null;
  update team_duels d
     set status = 'finished', finish_reason = reason, finished_at = now(),
         winner_team = case when s.cp > s.op then d.challenger_team
                            when s.op > s.cp then d.opponent_team end
    from (select coalesce(sum(r.points) filter (where r.winner_team = t.challenger_team), 0) as cp,
                 coalesce(sum(r.points) filter (where r.winner_team = t.opponent_team), 0) as op
            from team_duels t left join team_duel_rounds r on r.duel_id = t.id
           where t.id = did) s
   where d.id = did;
end $$;

drop function if exists team_duel_settle(bigint);

-- Every submission that could decide a race in play: accepted, or still being
-- judged, and sent in time by someone racing. `side` is who it would win for.
-- Only submissions Codeforces reported count, so marking a problem as solved here
-- wins nothing. Rejected ones are not here: they decide nothing.
create or replace view race_evidence as
with races as (
  select 'duel' as kind, d.id, 1 as round_no, d.guild_id, d.problem_id,
         d.started_at as opened_at, d.deadline_at, u.id as user_id, u.id as side
    from duels d cross join lateral (values (d.challenger_id), (d.opponent_id)) u(id)
   where d.status = 'active' and d.mode = 'classic'
  union all
  select 'bullet', d.id, r.round_no, d.guild_id, r.problem_id,
         r.opened_at, d.deadline_at, u.id, u.id
    from duels d join duel_rounds r on r.duel_id = d.id and r.closed_at is null
   cross join lateral (values (d.challenger_id), (d.opponent_id)) u(id)
   where d.status = 'active' and d.mode = 'bullet'
  union all
  select 'team', d.id, r.round_no, d.guild_id, r.problem_id,
         r.opened_at, d.deadline_at, p.user_id, p.team_id
    from team_duels d join team_duel_rounds r on r.duel_id = d.id and r.closed_at is null
    join team_duel_players p on p.duel_id = d.id
   where d.status = 'active'
  union all
  select 'match', m.id, 1, b.guild_id, m.problem_id,
         m.started_at, m.deadline_at, u.id, u.id
    from battle_matches m join battles b on b.id = m.battle_id
   cross join lateral (values (m.a_id), (m.b_id)) u(id)
   where m.status = 'active'
)
select r.*, s.submitted_at, s.external_submission_id, coalesce(s.verdict = 'OK', false) as accepted
  from races r
  join submissions s on s.user_id = r.user_id and s.problem_id = r.problem_id
   and s.source = 'cf_api' and s.submitted_at between r.opened_at and r.deadline_at
 where s.verdict is null or s.verdict in ('OK', 'TESTING');

-- Who has won. The earliest accepted solution, on the judge's clock and then by
-- submission id. While the other side has an earlier one still being judged,
-- there is no winner yet: results don't always arrive in the order of sending.
create or replace view race_winners as
select distinct on (w.kind, w.id, w.round_no) w.*
  from race_evidence w
 where w.accepted
   and not exists (
     select from race_evidence e
      where e.kind = w.kind and e.id = w.id and e.round_no = w.round_no and e.side <> w.side
        and (e.submitted_at, e.external_submission_id) < (w.submitted_at, w.external_submission_id))
 order by w.kind, w.id, w.round_no, w.submitted_at, w.external_submission_id;

-- Apply every win we hold. A classic race ends; a bullet round closes and the
-- next one opens in the same transaction, so nobody sees a gap. When the catalog
-- has nothing left for these players, the duel ends on points.
create or replace function arena_settle(gid bigint default null) returns void
language plpgsql as $$
declare
  w record;
  did bigint;
begin
  for w in select * from race_winners
            where gid is null or guild_id = gid order by kind, id
  loop
    if w.kind = 'duel' then
      update duels
         set status = 'finished', finish_reason = 'solve', winner_id = w.side,
             winning_submitted_at = w.submitted_at, finished_at = now()
       where id = w.id and status = 'active';
    elsif w.kind = 'bullet' then
      perform from duels where id = w.id and status = 'active' for update;
      continue when not found;
      update duel_rounds
         set winner_id = w.side, won_at = w.submitted_at, closed_at = now()
       where duel_id = w.id and round_no = w.round_no and closed_at is null;
    elsif w.kind = 'match' then
      perform battle_settle_match(w.id, 'solve', w.side, w.submitted_at);
    else
      perform from team_duels where id = w.id and status = 'active' for update;
      continue when not found;
      update team_duel_rounds
         set winner_team = w.side, winner_id = w.user_id, won_at = w.submitted_at, closed_at = now()
       where duel_id = w.id and round_no = w.round_no and closed_at is null;
      continue when not found;
      if (select mode from team_duels where id = w.id) = 'classic' then
        perform team_duel_finish(w.id, 'solve');
      elsif w.deadline_at > now() and not team_duel_open_round(w.id) then
        perform team_duel_finish(w.id, 'timeout');
      end if;
    end if;
  end loop;
  -- Also the safety net for a duel that started but never got its first round.
  for did in select d.id from duels d
              where (gid is null or d.guild_id = gid) and d.status = 'active' and d.mode = 'bullet'
                and d.deadline_at > now()
                and not exists (select from duel_rounds r where r.duel_id = d.id and r.closed_at is null)
              order by d.id
  loop
    if bullet_open_round(did) = 0 then
      perform bullet_finish(did);
    end if;
  end loop;
end $$;

-- The host stops waiting for Codeforces. Each match whose clock ran out goes to
-- whoever has an accepted solution, if anyone does, and is a tie otherwise.
-- Returns how many it ended.
create or replace function battle_end_wait(bid bigint) returns int language plpgsql as $$
declare
  m record;
  n int := 0;
begin
  for m in select b.id, w.side, w.submitted_at
             from battle_matches b
             left join lateral (
               select e.side, e.submitted_at from race_evidence e
                where e.kind = 'match' and e.id = b.id and e.accepted
                order by e.submitted_at, e.external_submission_id limit 1) w on true
            where b.battle_id = bid and b.status = 'active'
              and b.deadline_at + bell_grace() <= now()
            order by b.id
  loop
    if battle_settle_match(m.id, case when m.side is null then 'timeout' else 'solve' end,
                           m.side, m.submitted_at) then
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- A team that no longer exists can't play, so its open challenges go with it.
create or replace function team_duel_disband() returns trigger language plpgsql as $$
begin
  update team_duels set status = 'cancelled'
   where status = 'pending' and new.id in (challenger_team, opponent_team);
  return new;
end $$;
drop trigger if exists team_duel_disband on camp_teams;
create trigger team_duel_disband after update of archived on camp_teams
  for each row when (new.archived and not old.archived) execute function team_duel_disband();

create or replace function notify_team_duel_change() returns trigger language plpgsql as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'team_duel', 'guild_id', new.guild_id, 'duel_id', new.id, 'status', new.status)::text);
  return new;
end $$;
drop trigger if exists team_duels_notify on team_duels;
create trigger team_duels_notify after insert or update on team_duels
  for each row execute function notify_team_duel_change();

create or replace function notify_team_duel_round_change() returns trigger language plpgsql as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'team_duel', 'guild_id', guild_id, 'duel_id', id, 'status', 'round')::text)
    from team_duels where id = new.duel_id;
  return new;
end $$;
drop trigger if exists team_duel_rounds_notify on team_duel_rounds;
create trigger team_duel_rounds_notify after insert or update on team_duel_rounds
  for each row execute function notify_team_duel_round_change();

-- The inbox, one row per member. The kinds are the ones duels already use, and
-- payload.team is the recipient's own team, so a row can say "your team".
alter table notifications add column if not exists
  team_duel_id bigint references team_duels(id) on delete cascade;
create unique index if not exists notifications_once_per_team_duel
  on notifications (user_id, team_duel_id, kind) where team_duel_id is not null;

create or replace function team_duel_inbox() returns trigger language plpgsql as $$
declare
  news  text;
  actor bigint := new.acted_by;
  extra jsonb := '{}';
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then return new; end if;
    news := 'duel_challenge';
    actor := new.challenged_by;
    extra := jsonb_build_object('duration_s', new.duration_s,
      'bullet_start_rating', new.bullet_start_rating, 'bullet_step', new.bullet_step);
  elsif old.status = 'pending' and new.status = 'active' then
    news := 'duel_accepted';
    -- Answered, so it is no longer waiting on anyone else in the team.
    update notifications set seen_at = coalesce(seen_at, now()), read_at = now()
     where team_duel_id = new.id and kind = 'duel_challenge' and read_at is null;
  elsif old.status = 'pending' and new.status = 'declined' then
    news := 'duel_declined';
  elsif old.status = 'pending' and new.status = 'expired' then
    news := 'duel_expired';
    actor := null;
  elsif old.status = 'active' and new.status = 'finished' then
    news := 'duel_finished';
    if new.finish_reason <> 'forfeit' then actor := null; end if;
    select jsonb_build_object('winner_team', new.winner_team, 'finish_reason', new.finish_reason,
        'challenger_points', coalesce(sum(points) filter (where winner_team = new.challenger_team), 0),
        'opponent_points', coalesce(sum(points) filter (where winner_team = new.opponent_team), 0))
      into extra from team_duel_rounds where duel_id = new.id;
  else
    return new;
  end if;

  insert into notifications (user_id, guild_id, kind, team_duel_id, actor_id, payload)
  select x.user_id, new.guild_id, news, new.id, actor,
         jsonb_build_object('mode', new.mode, 'team', x.team_id) || extra
    from (
      -- Before the start a team is whoever is on it now. After, it is who plays.
      select user_id, team_id from team_duel_players
       where duel_id = new.id and new.status in ('active', 'finished')
      union all
      select user_id, team_id from camp_seats
       where new.status in ('pending', 'declined', 'expired')
         -- The team that was asked reads the outcome off its challenge row.
         and (team_id = new.challenger_team or team_id = new.opponent_team and new.status = 'pending')
    ) x
    join guild_memberships m on m.guild_id = new.guild_id and m.user_id = x.user_id
   -- Whoever just did it doesn't need telling, except how the duel ended.
   where news = 'duel_finished' or x.user_id is distinct from actor
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists team_duels_inbox_insert on team_duels;
create trigger team_duels_inbox_insert after insert on team_duels
  for each row execute function team_duel_inbox();
drop trigger if exists team_duels_inbox_update on team_duels;
create trigger team_duels_inbox_update after update of status on team_duels
  for each row when (old.status is distinct from new.status) execute function team_duel_inbox();

-- A submission in a live duel, contest or match that isn't accepted (yet): being
-- judged, or rejected. notify_solve announces the accepted ones. No problem in
-- the payload, because a running match's problem is known only to its players.
-- A contest's last results can come after it has finished.
create or replace function announce_attempt(new submissions) returns void language plpgsql as $$
begin
  if new.verdict='OK' or new.problem_id is null or new.submitted_at<now()-interval '1 day' then
    return;
  end if;
  perform pg_notify('standings',json_build_object('type','attempt','guild_id',x.guild_id,'user_id',new.user_id)::text)
  from (
    select d.guild_id from duels d
     where d.status='active' and new.user_id in (d.challenger_id,d.opponent_id)
       and new.submitted_at>=d.started_at
       and (d.problem_id=new.problem_id or exists(
         select from duel_rounds r where r.duel_id=d.id and r.problem_id=new.problem_id))
    union
    select d.guild_id from team_duels d
      join team_duel_players p on p.duel_id=d.id and p.user_id=new.user_id
      join team_duel_rounds r on r.duel_id=d.id and r.problem_id=new.problem_id
     where d.status='active' and new.submitted_at>=d.started_at
    union
    select c.guild_id from guild_contests c
      join guild_contest_players p on p.contest_id=c.id and p.user_id=new.user_id
      join guild_contest_problems g on g.contest_id=c.id and g.problem_id=new.problem_id
     where c.status in ('active','finished') and new.submitted_at between c.started_at and c.ends_at
    union
    select b.guild_id from battle_matches m join battles b on b.id=m.battle_id
     where m.status='active' and new.user_id in (m.a_id,m.b_id)
       and m.problem_id=new.problem_id and new.submitted_at>=m.started_at
  ) x;
end $$;
create or replace function notify_attempt() returns trigger language plpgsql as $$
begin
  perform announce_attempt(new);
  return new;
end $$;
drop trigger if exists attempt_notify on submissions;
create trigger attempt_notify after insert on submissions
  for each row execute function notify_attempt();
drop trigger if exists attempt_verdict_notify on submissions;
create trigger attempt_verdict_notify after update of verdict on submissions
  for each row when (old.verdict is distinct from new.verdict) execute function notify_attempt();

-- One that will never get a result: gone from Codeforces, or its account was
-- unlinked. Nothing may go on saying it is being judged.
create or replace function unjudged_gone() returns trigger language plpgsql as $$
declare
  gid bigint;
begin
  for gid in
    delete from camp_attempts a using camp_rounds r
     where r.id=a.round_id and r.judge='cf' and a.verdict='TESTING'
       and a.external_id=old.external_submission_id and a.user_id=old.user_id
    returning r.guild_id
  loop
    perform pg_notify('standings',json_build_object('type','camp','guild_id',gid)::text);
  end loop;
  perform announce_attempt(old);
  return old;
end $$;
drop trigger if exists unjudged_gone on submissions;
create trigger unjudged_gone after delete on submissions
  for each row when (old.source='cf_api' and (old.verdict is null or old.verdict='TESTING'))
  execute function unjudged_gone();

-- Draw disjoint topic sets that nobody in the guild has submitted to, solved or not.
-- With a difficulty range each topic climbs evenly from the lowest to the highest.
-- Prefer problems this guild hasn't used, then ones used least recently.
create or replace function camp_draw(rid bigint, lanes text[], amount int) returns void language plpgsql as $$
declare
  lane text;
  lane_num int := 0;
  short text;
  gid bigint;
  low int;
  high int;
begin
  select guild_id,min_rating,max_rating into strict gid,low,high from camp_rounds where id=rid;
  foreach lane in array lanes loop
    with wanted as (
      -- How many at each rating. Codeforces rates in hundreds. Without a range
      -- there is one row, with no rating to match.
      select target,count(*) need from (
        select case when low is not null and high is not null then
          round((low+(high-low)*i::numeric/greatest(amount-1,1))/100)::int*100 end target
        from generate_series(0,amount-1) i) climb
      group by target
    ), fresh as (
      select pc.id,pc.rating,w.target,w.need,
        row_number() over(partition by w.target order by history.last_used nulls first,random()) nth
      from wanted w join problem_catalog pc on w.target is null or pc.rating=w.target
      left join (select cp.problem_id,max(r.starts) last_used from camp_problems cp
        join camp_rounds r on r.id=cp.round_id where r.guild_id=gid and not r.cancelled
        group by cp.problem_id) history on history.problem_id=pc.id
      where pc.source='cf' and pc.active and pc.contest_id is not null and pc.rating is not null
        and (lane='mixed' or lane=any(pc.tags))
        and not ('interactive'=any(pc.tags))
        and not exists(select from camp_problems where round_id=rid and problem_id=pc.id)
        and not exists(select from submissions s join guild_memberships m on m.user_id=s.user_id
          where m.guild_id=gid and s.problem_id=pc.id)
    ), picked as (
      insert into camp_problems(round_id,problem_id,pos,topic)
      select rid,id,lane_num*amount+row_number() over(order by rating,id),lane
      from fresh where nth<=need
    )
    select case lane when 'mixed' then 'There are' when 'dp' then 'Dynamic programming has'
        else upper(left(lane,1))||substr(lane,2)||' has' end
      ||' too few problems'||coalesce(' rated '||string_agg(target::text,', ' order by target),'')
      ||' that nobody in the guild has tried.' into short
    from wanted w
    where need>(select count(*) from fresh f where f.target is not distinct from w.target)
    having count(*)>0;
    if short is not null then raise exception '%',short using errcode='P0001'; end if;
    lane_num := lane_num+1;
  end loop;
end $$;

-- Publish the next week's round as soon as this one starts. The previous ID serializes retries.
create or replace function camp_schedule_next(gid bigint) returns void language plpgsql as $$
declare
  prev camp_rounds;
  next_id bigint;
  next_start timestamptz;
begin
  for prev in select * from camp_rounds r where r.guild_id=gid and r.repeat_weekly
    and not r.cancelled and r.starts<=now()
    and not exists(select from camp_rounds n where n.previous=r.id)
    for update skip locked loop
    next_start := prev.ends + floor(greatest(0,extract(epoch from now()-prev.ends))/604800)*interval '168 hours';
    if next_start<=now() then next_start := next_start+interval '168 hours'; end if;
    insert into camp_rounds(guild_id,title,mode,judge,starts,ends,topics,repeat_weekly,previous,created_by,
        min_rating,max_rating)
      values(gid,prev.title,'marathon','cf',next_start,next_start+interval '168 hours',
        prev.topics,true,prev.id,prev.created_by,prev.min_rating,prev.max_rating) on conflict(previous) do nothing returning id into next_id;
    if next_id is not null then
      perform camp_draw(next_id,prev.topics,20);
      perform pg_notify('standings',json_build_object('type','camp','guild_id',gid)::text);
    end if;
  end loop;
end $$;

create table if not exists kattis_connections (
  user_id bigint primary key references users on delete cascade,
  credentials bytea not null,
  version uuid not null default gen_random_uuid(),
  status text not null default 'Saved'
);
create table if not exists kattis_jobs (
  id uuid primary key,
  user_id bigint not null references users,
  version uuid not null,
  problem_id bigint not null references problem_catalog,
  round_id bigint references camp_rounds,
  source bytea,
  created timestamptz not null default clock_timestamp(),
  claimed timestamptz,
  state text not null default 'queued',
  result jsonb not null default '{}',
  language text not null default 'C++'
);
create index if not exists kattis_pending on kattis_jobs(created) where state in ('queued','judging');
create index if not exists kattis_owner on kattis_jobs(user_id,created desc);

create or replace function kattis_cancel_queued() returns trigger language plpgsql as $$
begin
  update kattis_jobs set state='done',source=null,
    result='{"error":"Connection changed. Queued submission cancelled."}'
    where user_id=old.user_id and state='queued';
  return old;
end $$;
drop trigger if exists kattis_cancel_queued on kattis_connections;
create trigger kattis_cancel_queued after update of version or delete on kattis_connections
  for each row execute function kattis_cancel_queued();

-- Submission ID breaks ties inside the same CF timestamp. Arrival order never decides a winner.
create or replace view camp_solves as
with runs as (
 select a.*, r.guild_id, r.mode, r.starts,
   row_number() over(partition by r.guild_id,a.round_id,a.entry_id,a.problem_id
     order by a.sent,a.external_id) as ordinal,
   count(*) filter(where a.verdict in ('WRONG_ANSWER','TIME_LIMIT_EXCEEDED','MEMORY_LIMIT_EXCEEDED',
    'RUNTIME_ERROR','OUTPUT_LIMIT_EXCEEDED','PRESENTATION_ERROR','IDLENESS_LIMIT_EXCEEDED'))
    over(partition by r.guild_id,a.round_id,a.entry_id,a.problem_id order by a.sent,a.external_id) as rejects
 from camp_attempts a join camp_rounds r on a.round_id=r.id
 where not r.cancelled and a.sent>=r.starts and a.sent<r.ends
), accepted as (
 select distinct on (guild_id,round_id,entry_id,problem_id) * from runs where verdict='OK'
 order by guild_id,round_id,entry_id,problem_id,sent,external_id
)
select *,row_number() over(partition by guild_id,round_id,problem_id order by sent,external_id)=1 as first,
 floor(extract(epoch from sent-starts)/60)::int as minutes from accepted;

-- Outside sprints, an entry is listed once it has submitted something in time.
create or replace view camp_scores as
with totals as (
 select r.guild_id, e.round_id, e.id, e.team_id, e.name, r.mode,
   count(s.problem_id)::int solves, count(*) filter(where s.first)::int firsts,
   case when r.mode in ('icpc','solo') then coalesce(sum(s.minutes+20*s.rejects),0)::int else 0 end penalty,
   case when r.mode in ('icpc','solo') then max(s.sent) end last_ac,
   min(s.minutes) opening
 from camp_entries e join camp_rounds r on r.id=e.round_id
 left join camp_solves s on s.guild_id=r.guild_id and s.round_id=e.round_id and s.entry_id=e.id
 where not r.cancelled and (r.mode='sprint' or exists(
   select from camp_attempts a where a.round_id=e.round_id and a.entry_id=e.id
     and a.sent>=r.starts and a.sent<r.ends))
 group by r.id,e.id
)
select *,rank() over(partition by guild_id,round_id order by
  case when mode='sprint' then firsts else solves end desc,penalty,last_ac)::int place
from totals;

-- The AI problem solver (worker/solver.py): each problem is worked through once
-- and filed under techniques. Separate from topics, which mirror Codeforces tags
-- and feed mastery. Nothing here changes a score.
create table if not exists techniques (
  slug text primary key,
  name text not null,
  area text not null,       -- one of the 8 areas, without the 'cat-' prefix
  ordering int not null
);

-- One batch of model requests. Spend lives here so it survives anything that
-- happens to the problems. An open job holds its worst case against the budget.
create table if not exists solver_jobs (
  id uuid primary key,      -- prefixes every request ID in the batch
  model text not null,
  created timestamptz not null default now(),
  sending timestamptz,      -- set just before the batch is created
  batch_id text unique,
  closed timestamptz,
  usd numeric not null
);
-- One open job at a time, across every worker. This is the claim.
create unique index if not exists solver_one_open on solver_jobs ((true)) where closed is null;

create table if not exists problem_solutions (
  problem_id bigint primary key references problem_catalog on delete cascade,
  -- claimed: in the open job. waiting: failed, and may be tried again. done: final.
  status text not null default 'claimed' check (status in ('claimed','waiting','done')),
  job uuid references solver_jobs,
  attempts int not null default 0,   -- failed attempts
  error text,
  saw_statement boolean not null default false,
  confidence text check (confidence in ('low','medium','high')),
  outline text,                      -- null when the model did not know the problem
  model text,
  prompt_version int,
  updated timestamptz not null default now()
);
create index if not exists problem_solutions_job on problem_solutions(job) where status='claimed';

create table if not exists problem_techniques (
  problem_id bigint not null references problem_solutions on delete cascade,
  technique text not null references techniques,
  primary key (technique, problem_id)
);
create index if not exists problem_techniques_problem on problem_techniques(problem_id);

-- Problems a user is competing on right now, in any kind of contest. Hints and
-- technique lists leave these out. Any member can still enter an open round, so
-- its problems are live for the whole guild.
create or replace view live_problems as
select cs.user_id, sp.problem_id
  from contest_sessions cs join contest_set_problems sp on sp.set_id = cs.set_id
 where cs.ended_at is null and now() < cs.started_at + cs.duration_s * interval '1 second'
union
select p.user_id, cp.problem_id
  from camp_rounds r join camp_players p on p.round_id = r.id
  join camp_problems cp on cp.round_id = r.id
 where not r.cancelled and r.starts <= now() and now() < r.ends
union
select m.user_id, cp.problem_id
  from camp_rounds r join guild_memberships m on m.guild_id = r.guild_id
  join camp_problems cp on cp.round_id = r.id
 where not r.cancelled and r.mode <> 'sprint' and r.starts <= now() and now() < r.ends
union
select u.user_id, x.problem_id
  from duels d cross join lateral (values (d.challenger_id), (d.opponent_id)) u(user_id)
  cross join lateral (
    select d.problem_id where d.problem_id is not null
    union all select dr.problem_id from duel_rounds dr where dr.duel_id = d.id) x
 where d.status = 'active'
union
select p.user_id, r.problem_id
  from team_duels d join team_duel_players p on p.duel_id = d.id
  join team_duel_rounds r on r.duel_id = d.id
 where d.status = 'active'
union
select gp.user_id, g.problem_id
  from guild_contests c join guild_contest_players gp on gp.contest_id = c.id
  join guild_contest_problems g on g.contest_id = c.id
 where c.status = 'active'
union
select u.user_id, m.problem_id
  from battle_matches m cross join lateral (values (m.a_id), (m.b_id)) u(user_id)
 where m.status = 'active';
