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
-- technique lists leave these out.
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
select u.user_id, x.problem_id
  from duels d cross join lateral (values (d.challenger_id), (d.opponent_id)) u(user_id)
  cross join lateral (
    select d.problem_id where d.problem_id is not null
    union all select dr.problem_id from duel_rounds dr where dr.duel_id = d.id) x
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
