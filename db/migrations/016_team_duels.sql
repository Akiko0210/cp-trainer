-- Team duels: two Bootcamp teams race each other, Classic or Bullet.
-- New tables only, plus one nullable column on notifications, so the version
-- already live keeps working while this lands. Idempotent, same as schema.sql.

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

-- Give each open round to the first team with an accepted solution, then open
-- the next one or end the duel. The judge's clock decides, tie-broken by
-- submission id. Only submissions Codeforces reported count, so marking a
-- problem as solved here wins nothing. arena_sweep() runs this before it looks
-- at any clock, so a solve we already hold is never lost to the bell.
create or replace function team_duel_settle(gid bigint default null) returns void
language plpgsql as $$
declare
  d team_duels%rowtype;
  w record;
begin
  for d in select * from team_duels
            where status = 'active' and (gid is null or guild_id = gid)
            order by id for update
  loop
    select r.round_no, p.team_id, p.user_id, s.submitted_at into w
      from team_duel_rounds r
      join team_duel_players p on p.duel_id = r.duel_id
      join submissions s on s.user_id = p.user_id and s.problem_id = r.problem_id
     where r.duel_id = d.id and r.closed_at is null
       and s.verdict = 'OK' and s.source = 'cf_api'
       and s.submitted_at between r.opened_at and d.deadline_at
     order by s.submitted_at, s.external_submission_id limit 1;
    continue when not found;
    update team_duel_rounds
       set winner_team = w.team_id, winner_id = w.user_id, won_at = w.submitted_at, closed_at = now()
     where duel_id = d.id and round_no = w.round_no;
    if d.mode = 'classic' then
      perform team_duel_finish(d.id, 'solve');
    elsif d.deadline_at > now() and not team_duel_open_round(d.id) then
      -- Nothing left that nobody has tried: it ends on points.
      perform team_duel_finish(d.id, 'timeout');
    end if;
  end loop;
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

-- Every clock-driven transition, now with team duels.
create or replace function arena_sweep(gid bigint default null) returns void
language plpgsql as $$
begin
  -- duels
  update duels set status = 'expired'
   where (gid is null or guild_id = gid) and status = 'pending' and expires_at < now();
  update duels set status = 'finished', finish_reason = 'timeout', finished_at = now()
   where (gid is null or guild_id = gid) and status = 'active' and mode = 'classic'
     and deadline_at < now();
  perform bullet_finish(id) from duels
   where (gid is null or guild_id = gid) and status = 'active' and mode = 'bullet'
     and deadline_at < now();

  -- team duels: solves first, so one we already hold beats the bell
  update team_duels set status = 'expired'
   where (gid is null or guild_id = gid) and status = 'pending' and expires_at < now();
  perform team_duel_settle(gid);
  perform team_duel_finish(id, 'timeout') from team_duels
   where (gid is null or guild_id = gid) and status = 'active' and deadline_at < now();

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
    where (gid is null or b.guild_id = gid) and m.status = 'active' and m.deadline_at < now();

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

-- Tell the page about submissions in a live team duel too.
create or replace function notify_attempt() returns trigger language plpgsql as $$
begin
  if new.verdict='OK' or new.problem_id is null or new.submitted_at<now()-interval '1 day' then
    return new;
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
     where c.status='active' and new.submitted_at>=c.started_at
    union
    select b.guild_id from battle_matches m join battles b on b.id=m.battle_id
     where m.status='active' and new.user_id in (m.a_id,m.b_id)
       and m.problem_id=new.problem_id and new.submitted_at>=m.started_at
  ) x;
  return new;
end $$;

-- Hints stay hidden from everyone playing.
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
