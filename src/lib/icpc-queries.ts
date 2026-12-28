import { rank, type Cell, type Entry, type Verdict } from "./contest-score";
import { one, q } from "./db";

/*
  Personal solved checks include manual timer/mark-solved records and actual
  Accepted results from the optional Kattis CLI worker. The same canonical
  problem counts once. Only eligible judged attempts feed Bootcamp standings.
*/

export type ContestSet = {
  id: number;
  slug: string;
  name: string;
  level: string;
  region: string | null;
  series: string | null;
  year: number | null;
  url: string;
  problem_count: number;
  solved_count: number;
  min_difficulty: number | null;
  max_difficulty: number | null;
  last_session_at: string | null;
  sessions: number;
};

export async function getContestSets(
  userId: number,
  filters: { level?: string; region?: string; series?: string; year?: number } = {},
): Promise<ContestSet[]> {
  return q<ContestSet>(
    `select s.id, s.slug, s.name, s.level, s.region, s.series, s.year, s.url,
            count(sp.problem_id)::int as problem_count,
            count(*) filter (where sol.problem_id is not null)::int as solved_count,
            min(p.kattis_difficulty) as min_difficulty,
            max(p.kattis_difficulty) as max_difficulty,
            (select max(cs.started_at) from contest_sessions cs
              where cs.set_id = s.id and cs.user_id = $1) as last_session_at,
            (select count(*) from contest_sessions cs
              where cs.set_id = s.id and cs.user_id = $1)::int as sessions
     from offered_sets s
     join contest_set_problems sp on sp.set_id = s.id
     join problem_catalog p on p.id = sp.problem_id
     left join (
       select distinct problem_id from submissions
       where user_id = $1 and verdict = 'OK'
     ) sol on sol.problem_id = sp.problem_id
     where ($2::text is null or s.level = $2)
       and ($3::text is null or s.region = $3)
       and ($4::text is null or s.series = $4)
       and ($5::int is null or s.year = $5)
     group by s.id, s.slug, s.name, s.level, s.region, s.series, s.year, s.url
     order by s.year desc nulls last, s.name`,
    [
      userId,
      filters.level ?? null,
      filters.region ?? null,
      filters.series ?? null,
      filters.year ?? null,
    ],
  );
}

export type SetFilterOptions = {
  levels: { level: string; n: number }[];
  years: number[];
  regions: { region: string; n: number }[];
  series: { series: string; region: string; level: string; n: number }[];
};

export async function getSetFilterOptions(): Promise<SetFilterOptions> {
  const [levels, years, regions, series] = await Promise.all([
    q<{ level: string; n: number }>(
      `select level, count(*)::int as n from offered_sets group by level`,
    ),
    q<{ year: number }>(
      `select distinct year from offered_sets where year is not null order by year desc`,
    ),
    q<{ region: string; n: number }>(
      `select region, count(*)::int as n from offered_sets
       where region is not null group by region order by n desc`,
    ),
    q<{ series: string; region: string; level: string; n: number }>(
      `select series, min(region) as region, min(level) as level, count(*)::int as n
       from offered_sets where series is not null
       group by series order by series`,
    ),
  ]);
  return { levels, years: years.map((r) => r.year), regions, series };
}

// The user's own ladder: how much of each rung they've actually practised.
export type LadderRung = {
  level: string;
  sets: number;
  problems: number;
  solved: number;
  sessions: number;
};

export async function getLadder(userId: number): Promise<LadderRung[]> {
  return q<LadderRung>(
    `select s.level,
            count(distinct s.id)::int as sets,
            count(sp.problem_id)::int as problems,
            count(*) filter (where sol.problem_id is not null)::int as solved,
            (select count(*) from contest_sessions cs
               join contest_sets s2 on s2.id = cs.set_id
              where cs.user_id = $1 and s2.level = s.level)::int as sessions
     from offered_sets s
     join contest_set_problems sp on sp.set_id = s.id
     left join (
       select distinct problem_id from submissions
       where user_id = $1 and verdict = 'OK'
     ) sol on sol.problem_id = sp.problem_id
     where s.level <> 'practice'
     group by s.level`,
    [userId],
  );
}

export type SetProblem = {
  id: number;
  external_id: string;
  title: string;
  url: string;
  kattis_difficulty: number | null;
  ordering: number | null;
  solved: boolean;
  attempt_id: number | null;
  has_hint: boolean;
};

export async function getSetDetail(userId: number, slug: string) {
  const set = await one<ContestSet>(
    `select s.*, count(sp.problem_id)::int as problem_count,
            0 as solved_count, null::real as min_difficulty,
            null::real as max_difficulty, null::timestamptz as last_session_at
     from contest_sets s
     join contest_set_problems sp on sp.set_id = s.id
     where s.slug = $1 group by s.id`,
    [slug],
  );
  if (!set) return null;

  // The attempt is the practice timer, if one is running on this problem. What
  // happened in a virtual contest comes from getContest instead.
  const problems = await q<SetProblem>(
    `select p.id, p.external_id, p.title, p.url, p.kattis_difficulty, sp.ordering,
            exists (select 1 from submissions s
                    where s.user_id = $1 and s.problem_id = p.id
                      and s.verdict = 'OK') as solved,
            a.id as attempt_id,
            exists (select 1 from problem_solutions h
                    where h.problem_id = p.id and h.outline is not null) as has_hint
     from contest_set_problems sp
     join problem_catalog p on p.id = sp.problem_id
     left join attempts a on a.problem_id = p.id and a.user_id = $1
       and a.ended_at is null and a.session_id is null
     where sp.set_id = $2
     order by sp.ordering nulls last, p.external_id`,
    [userId, set.id],
  );
  return { set, problems };
}

export type OpenSession = {
  id: number;
  set_id: number;
  set_slug: string;
  set_name: string;
  started_at: string;
  duration_s: number;
};

/** The running contest, if any. One whose time ran out is closed on the way. */
export async function getOpenSession(userId: number): Promise<OpenSession | null> {
  const open = await one<OpenSession & { expired: boolean }>(
    `select cs.id, cs.set_id, s.slug as set_slug, s.name as set_name,
            cs.started_at, cs.duration_s,
            cs.started_at + cs.duration_s * interval '1 second' <= now() as expired
     from contest_sessions cs join contest_sets s on s.id = cs.set_id
     where cs.user_id = $1 and cs.ended_at is null`,
    [userId],
  );
  if (!open) return null;
  if (open.expired) {
    await closeSession(userId, open.id);
    return null;
  }
  return open;
}

/** Ends a contest now, or at its bell if that has already rung. */
export async function closeSession(userId: number, sessionId: number) {
  await q(
    `with closed as (
       update contest_sessions
          set ended_at = least(now(), started_at + duration_s * interval '1 second')
        where id = $1 and user_id = $2 and ended_at is null
        returning id, ended_at)
     update attempts a set ended_at = closed.ended_at, outcome = coalesce(a.outcome, 'gave_up')
       from closed where a.session_id = closed.id and a.ended_at is null`,
    [sessionId, userId],
  );
}

/** A submission sent to the judge from here, whether or not it has a verdict yet. */
export type ContestRun = {
  id: string;
  problem_id: number;
  language: string;
  at_s: number;
  state: "queued" | "judging" | "done";
  verdict: string | null;
  /** Kattis's own wording, for the rare verdict with no code here. */
  label: string | null;
  failed_test_case: number | null;
  details: string | null;
  error: string | null;
  submission_url: string | null;
};

export type ContestRow = {
  id: number;
  user_id: number;
  name: string;
  me: boolean;
  place: number;
  solved: number;
  penalty: number;
  cells: Record<number, Cell>;
};

export type Contest = {
  id: number;
  duration_s: number;
  elapsed_s: number;
  over: boolean;
  board: ContestRow[];
  runs: ContestRun[];
  by_hand: number[];
  tags: { problem_id: number; tag: string }[];
};

/*
  One contest, with its scoreboard. Guildmates appear with their first run of the
  same set, as it stood at the same point on the clock, so a virtual contest has
  someone to race. What they do later stays unknown until the clock gets there.
*/
export async function getContest(
  userId: number,
  sessionId: number,
): Promise<Contest | null> {
  await getOpenSession(userId); // closes it if the bell has rung
  const contest = await one<{
    id: number;
    set_id: number;
    duration_s: number;
    elapsed_s: number;
    over: boolean;
  }>(
    `select id, set_id, duration_s, ended_at is not null as over,
            case when ended_at is not null then duration_s
              else least(duration_s, floor(extract(epoch from now() - started_at)))::int
            end as elapsed_s
     from contest_sessions where id = $1 and user_id = $2`,
    [sessionId, userId],
  );
  if (!contest) return null;

  const [entrants, runs, by_hand, tags] = await Promise.all([
    q<Entry & { user_id: number; name: string }>(
      `with rivals as (
         select distinct on (cs.user_id) cs.id
         from contest_sessions cs
         where cs.set_id = $2 and cs.user_id <> $3
           and exists (select 1 from guild_memberships me
                       join guild_memberships them on them.guild_id = me.guild_id
                       where me.user_id = $3 and them.user_id = cs.user_id)
           and exists (select 1 from contest_runs r where r.session_id = cs.id)
         order by cs.user_id, cs.started_at)
       select cs.id, cs.user_id,
              coalesce(u.display_name, u.cf_handle, u.github_login, 'Member') as name,
              coalesce(json_agg(json_build_object(
                'problem', r.problem_id, 'verdict', r.verdict, 'at_s', r.at_s))
                filter (where r.problem_id is not null), '[]') as runs
       from contest_sessions cs
       join users u on u.id = cs.user_id
       left join contest_runs r on r.session_id = cs.id and r.at_s <= $4
       where cs.id = $1 or cs.id in (select id from rivals)
       group by cs.id, u.id`,
      [sessionId, contest.set_id, userId, contest.elapsed_s],
    ),
    q<ContestRun>(
      `select j.id, j.problem_id, j.language, j.state,
              floor(extract(epoch from j.created - cs.started_at))::int as at_s,
              j.result->>'code' as verdict, j.result->>'verdict' as label,
              (j.result->>'failed_test_case')::int as failed_test_case,
              j.result->>'details' as details, j.result->>'error' as error,
              j.result->>'submission_url' as submission_url
       from contest_sessions cs
       join contest_set_problems sp on sp.set_id = cs.set_id
       join kattis_jobs j on j.user_id = cs.user_id and j.problem_id = sp.problem_id
       where cs.id = $1 and j.created >= cs.started_at
         and j.created < least(cs.ended_at, cs.started_at + cs.duration_s * interval '1 second')
       order by j.created desc`,
      [sessionId],
    ),
    q<{ problem_id: number }>(
      `select distinct problem_id from attempts where session_id = $1 and outcome = 'ac'`,
      [sessionId],
    ),
    q<{ problem_id: number; tag: string }>(
      `select distinct a.problem_id, m.tag from attempts a
       join mistakes m on m.attempt_id = a.id where a.session_id = $1`,
      [sessionId],
    ),
  ]);
  return {
    id: contest.id,
    duration_s: contest.duration_s,
    elapsed_s: contest.elapsed_s,
    over: contest.over,
    board: rank(entrants).map((row) => ({ ...row, me: row.user_id === userId })),
    runs,
    by_hand: by_hand.map((r) => r.problem_id),
    tags,
  };
}

/** The most recent finished run of a set, for the results on its page. */
export async function getLastSessionId(
  userId: number,
  setId: number,
): Promise<number | null> {
  const row = await one<{ id: number }>(
    `select id from contest_sessions
     where user_id = $1 and set_id = $2 and ended_at is not null
     order by started_at desc limit 1`,
    [userId, setId],
  );
  return row?.id ?? null;
}

export type PastSession = {
  id: number;
  set_slug: string;
  set_name: string;
  started_at: string;
  problems: number;
  solved: number;
  penalty: number;
};

export async function getPastSessions(
  userId: number,
  limit = 8,
): Promise<PastSession[]> {
  const rows = await q<Omit<PastSession, "solved" | "penalty"> & { runs: Verdict[] }>(
    `select cs.id, s.slug as set_slug, s.name as set_name, cs.started_at,
            (select count(*) from contest_set_problems sp where sp.set_id = cs.set_id)::int as problems,
            coalesce((select json_agg(json_build_object(
               'problem', r.problem_id, 'verdict', r.verdict, 'at_s', r.at_s))
               from contest_runs r where r.session_id = cs.id), '[]') as runs
     from contest_sessions cs join contest_sets s on s.id = cs.set_id
     where cs.user_id = $1 and cs.ended_at is not null
     order by cs.started_at desc limit $2`,
    [userId, limit],
  );
  return rows.map(({ runs, ...row }) => {
    const [{ solved, penalty }] = rank([{ id: row.id, runs }]);
    return { ...row, solved, penalty };
  });
}
