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

create or replace function camp_departure() returns trigger language plpgsql as $$
begin
  delete from camp_invites where team_id=old.team_id;
  delete from camp_entries e using camp_rounds r where e.team_id=old.team_id
    and r.id=e.round_id and r.starts>now();
  update camp_teams set archived=true where id=old.team_id
    and not exists(select from camp_seats where team_id=old.team_id);
  return old;
end $$;
drop trigger if exists camp_departure on camp_seats;
create trigger camp_departure after delete on camp_seats for each row execute function camp_departure();

create or replace function camp_leave_guild() returns trigger language plpgsql as $$
begin
  delete from camp_entries e using camp_players p,camp_rounds r
    where p.entry_id=e.id and p.user_id=old.user_id and r.guild_id=old.guild_id
      and r.id=e.round_id and r.starts>now();
  return old;
end $$;
drop trigger if exists camp_leave_guild on guild_memberships;
create trigger camp_leave_guild after delete on guild_memberships for each row execute function camp_leave_guild();

-- Snapshot eligible evidence as it arrives. CF rejudgments can change the first solve.
create or replace function camp_cf_result() returns trigger language plpgsql as $$
begin
  if new.source <> 'cf_api' or new.problem_id is null then return new; end if;
  if tg_op='UPDATE' and old.verdict is not distinct from new.verdict then return new; end if;
  insert into camp_attempts(round_id,entry_id,user_id,problem_id,external_id,sent,verdict)
  select r.id,p.entry_id,p.user_id,new.problem_id,new.external_submission_id,new.submitted_at,coalesce(new.verdict,'TESTING')
    from camp_players p join camp_rounds r on r.id=p.round_id
    join camp_problems cp on cp.round_id=r.id and cp.problem_id=new.problem_id
    join users u on u.id=p.user_id and lower(u.cf_handle)=lower(p.handle)
    join guild_memberships gm on gm.user_id=p.user_id and gm.guild_id=r.guild_id
    where p.user_id=new.user_id and r.judge='cf' and not r.cancelled
      and new.submitted_at>=greatest(r.starts,gm.joined_at)
      and new.submitted_at<r.ends+interval '7 days'
      and (new.submitted_at>=r.ends or now()<r.ends+interval '2 hours')
  on conflict(round_id,external_id) do update set verdict=excluded.verdict
    where camp_attempts.verdict is distinct from excluded.verdict
      and camp_attempts.user_id=excluded.user_id;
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

-- Draw disjoint topic sets. Prefer unseen problems, then ones used least recently.
create or replace function camp_draw(rid bigint, lanes text[], amount int) returns void language plpgsql as $$
declare
  lane text;
  lane_num int := 0;
  n int;
  gid bigint;
begin
  select guild_id into strict gid from camp_rounds where id=rid;
  foreach lane in array lanes loop
    insert into camp_problems(round_id,problem_id,pos,topic)
    select rid,id,lane_num*amount+row_number() over(order by rating,id),lane from (
      select pc.id,pc.rating from problem_catalog pc
      left join (select cp.problem_id,max(r.starts) last_used from camp_problems cp
        join camp_rounds r on r.id=cp.round_id where r.guild_id=gid and not r.cancelled
        group by cp.problem_id) history on history.problem_id=pc.id
      where pc.source='cf' and pc.active and pc.contest_id is not null and pc.rating is not null
        and (lane='mixed' or lane=any(pc.tags))
        and not ('interactive'=any(pc.tags))
        and not exists(select from camp_problems where round_id=rid and problem_id=pc.id)
        and not exists(select from submissions s join guild_memberships m on m.user_id=s.user_id
          where m.guild_id=gid and s.problem_id=pc.id and s.verdict='OK')
      order by last_used nulls first, random() limit amount
    ) pool;
    get diagnostics n = row_count;
    if n<>amount then raise exception 'Insufficient fresh problems for %',lane using errcode='P0001'; end if;
    lane_num := lane_num+1;
  end loop;
end $$;

-- Keep a registration window open for the next week. The previous ID serializes retries.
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
    insert into camp_rounds(guild_id,title,mode,judge,starts,ends,topics,repeat_weekly,previous,created_by)
      values(gid,prev.title,'marathon','cf',next_start,next_start+interval '168 hours',
        prev.topics,true,prev.id,prev.created_by) on conflict(previous) do nothing returning id into next_id;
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
  result jsonb not null default '{}'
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

create or replace view camp_scores as
with totals as (
 select r.guild_id, e.round_id, e.id, e.team_id, e.name, r.mode,
   count(s.problem_id)::int solves, count(*) filter(where s.first)::int firsts,
   case when r.mode in ('icpc','solo') then coalesce(sum(s.minutes+20*s.rejects),0)::int else 0 end penalty,
   case when r.mode in ('icpc','solo') then max(s.sent) end last_ac,
   min(s.minutes) opening
 from camp_entries e join camp_rounds r on r.id=e.round_id
 left join camp_solves s on s.guild_id=r.guild_id and s.round_id=e.round_id and s.entry_id=e.id
 where not r.cancelled group by r.id,e.id
)
select *,rank() over(partition by guild_id,round_id order by
  case when mode='sprint' then firsts else solves end desc,penalty,last_ac)::int place
from totals;
