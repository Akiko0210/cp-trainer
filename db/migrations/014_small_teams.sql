-- Teams of one to three, and live events for submissions that aren't accepted.
--
-- A team can compete with one to three people. In marathons and 5-hour rounds it
-- can also grow during the round: a new teammate counts from when they joined.
-- When each player joined their team. Earlier submissions do not count.
alter table camp_players add column if not exists since timestamptz;

-- May this member enter with a submission sent at this moment?
create or replace function camp_eligible(rid bigint, uid bigint, sent timestamptz)
returns boolean language sql stable as $$
  select exists(
    select from camp_rounds r
    join guild_memberships m on m.guild_id=r.guild_id and m.user_id=uid and m.joined_at<=sent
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

-- Enter the member's team, or the member alone. Someone who joined after their
-- team entered is added to it. Does nothing if they cannot enter.
create or replace function camp_enter(rid bigint, uid bigint, sent timestamptz)
returns void language plpgsql as $$
declare
  r camp_rounds;
  tid bigint;
  eid bigint;
  late boolean;
begin
  -- Someone who linked Codeforces after their team entered.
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
    where (u.id=uid or not late and u.id in (select user_id from camp_seats where team_id=tid))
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

-- A submission in a live duel, contest or match that isn't accepted (yet): being
-- judged, or rejected. notify_solve announces the accepted ones. No problem in
-- the payload, because a running match's problem is known only to its players.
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
drop trigger if exists attempt_notify on submissions;
create trigger attempt_notify after insert on submissions
  for each row execute function notify_attempt();
drop trigger if exists attempt_verdict_notify on submissions;
create trigger attempt_verdict_notify after update of verdict on submissions
  for each row when (old.verdict is distinct from new.verdict) execute function notify_attempt();

-- Entries made while a team had to be full: each player now counts from their own
-- seat in rounds still running, and from the old line-up time in finished ones.
update camp_players p set since=coalesce(
    (select s.joined_at from camp_seats s
      where s.team_id=e.team_id and s.user_id=p.user_id and r.ends>now()), e.since)
  from camp_entries e join camp_rounds r on r.id=e.round_id
  where e.id=p.entry_id and e.since is not null and p.since is null;

-- Count what smaller teams have already sent to rounds still running, in order.
do $$
declare s submissions;
begin
  for s in
    select x.* from submissions x
     where x.source='cf_api' and exists(
       select from camp_rounds r join camp_problems cp on cp.round_id=r.id
       join guild_memberships m on m.guild_id=r.guild_id and m.user_id=x.user_id
       where r.judge='cf' and r.mode<>'sprint' and not r.cancelled and r.ends>now()
         and cp.problem_id=x.problem_id and x.submitted_at>=r.starts and x.submitted_at<r.ends)
     order by x.submitted_at,x.external_submission_id
  loop
    perform camp_count(s);
  end loop;
end $$;
