-- Sprints can draw from a chosen difficulty range. Null means no limit on that side.
alter table camp_rounds add column if not exists min_rating int;
alter table camp_rounds add column if not exists max_rating int;

-- Draw disjoint topic sets. Prefer unseen problems, then ones used least recently.
create or replace function camp_draw(rid bigint, lanes text[], amount int) returns void language plpgsql as $$
declare
  lane text;
  lane_num int := 0;
  n int;
  gid bigint;
  low int;
  high int;
begin
  select guild_id,min_rating,max_rating into strict gid,low,high from camp_rounds where id=rid;
  foreach lane in array lanes loop
    insert into camp_problems(round_id,problem_id,pos,topic)
    select rid,id,lane_num*amount+row_number() over(order by rating,id),lane from (
      select pc.id,pc.rating from problem_catalog pc
      left join (select cp.problem_id,max(r.starts) last_used from camp_problems cp
        join camp_rounds r on r.id=cp.round_id where r.guild_id=gid and not r.cancelled
        group by cp.problem_id) history on history.problem_id=pc.id
      where pc.source='cf' and pc.active and pc.contest_id is not null and pc.rating is not null
        and (low is null or pc.rating>=low) and (high is null or pc.rating<=high)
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
