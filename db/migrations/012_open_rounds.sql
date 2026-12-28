-- Marathons and 5-hour rounds need no registration. A team (or a player, in an
-- individual round) enters with its first submission, at any point before the
-- end, and is listed from then on. Sprints still register before the start.

-- When the entry's lineup was complete. Earlier submissions do not count.
-- Null for registered entries, whose lineup was complete before the start.
alter table camp_entries add column if not exists since timestamptz;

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
        select from camp_seats mine join camp_seats s on s.team_id=mine.team_id
        where mine.guild_id=r.guild_id and mine.user_id=uid
          -- The lineup is fixed by the team's first submission.
          and not exists(select from camp_entries e where e.round_id=rid and e.team_id=mine.team_id)
        having count(*)=3 and max(s.joined_at)<=sent)))
$$;

-- Enter the member's team, or the member alone. Does nothing if they cannot enter.
create or replace function camp_enter(rid bigint, uid bigint, sent timestamptz)
returns void language plpgsql as $$
declare
  r camp_rounds;
  tid bigint;
  eid bigint;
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
  insert into camp_entries(round_id,team_id,name,since)
    select rid,tid,
      coalesce((select name from camp_teams where id=tid),
        u.display_name,u.github_login,u.cf_handle,'Member '||uid),
      (select max(joined_at) from camp_seats where team_id=tid)
    from users u where u.id=uid returning id into eid;
  insert into camp_players(round_id,entry_id,user_id,handle,name)
    select rid,eid,u.id,u.cf_handle,coalesce(u.display_name,u.github_login,u.cf_handle,'Member '||u.id)
    from users u
    where (u.id=uid or u.id in (select user_id from camp_seats where team_id=tid))
      -- Someone who already competed for another team stays with it this round.
      and not exists(select from camp_players p where p.round_id=rid and p.user_id=u.id);
end $$;

-- Snapshot eligible evidence as it arrives. CF rejudgments can change the first solve.
create or replace function camp_cf_result() returns trigger language plpgsql as $$
begin
  if new.source <> 'cf_api' or new.problem_id is null then return new; end if;
  if tg_op='UPDATE' and old.verdict is not distinct from new.verdict then return new; end if;
  -- The date check keeps a first sync of years of history cheap.
  if new.submitted_at>now()-interval '8 days' then
    perform camp_enter(r.id,new.user_id,new.submitted_at)
      from guild_memberships m join camp_rounds r on r.guild_id=m.guild_id
      join camp_problems cp on cp.round_id=r.id and cp.problem_id=new.problem_id
      where m.user_id=new.user_id and r.judge='cf' and r.mode<>'sprint' and not r.cancelled
        and new.submitted_at>=r.starts and new.submitted_at<r.ends;
  end if;
  insert into camp_attempts(round_id,entry_id,user_id,problem_id,external_id,sent,verdict)
  select r.id,p.entry_id,p.user_id,new.problem_id,new.external_submission_id,new.submitted_at,coalesce(new.verdict,'TESTING')
    from camp_players p join camp_rounds r on r.id=p.round_id
    join camp_entries e on e.id=p.entry_id
    join camp_problems cp on cp.round_id=r.id and cp.problem_id=new.problem_id
    join users u on u.id=p.user_id and lower(u.cf_handle)=lower(p.handle)
    join guild_memberships gm on gm.user_id=p.user_id and gm.guild_id=r.guild_id
    where p.user_id=new.user_id and r.judge='cf' and not r.cancelled
      and new.submitted_at>=greatest(r.starts,gm.joined_at,e.since)
      and new.submitted_at<r.ends+interval '7 days'
      and (new.submitted_at>=r.ends or now()<r.ends+interval '2 hours')
  on conflict(round_id,external_id) do update set verdict=excluded.verdict
    where camp_attempts.verdict is distinct from excluded.verdict
      and camp_attempts.user_id=excluded.user_id;
  return new;
end $$;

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
select gp.user_id, g.problem_id
  from guild_contests c join guild_contest_players gp on gp.contest_id = c.id
  join guild_contest_problems g on g.contest_id = c.id
 where c.status = 'active'
union
select u.user_id, m.problem_id
  from battle_matches m cross join lateral (values (m.a_id), (m.b_id)) u(user_id)
 where m.status = 'active';
