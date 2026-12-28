-- Submissions in languages other than C++.
alter table kattis_jobs add column if not exists language text not null default 'C++';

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
