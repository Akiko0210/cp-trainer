import { one, q } from "@/lib/db";

/*
  What the AI problem solver (worker/solver.py) worked out. Kept apart from
  topics: those mirror Codeforces tags and feed mastery, these do neither.
  `live_problems` is what the user is competing on right now, and nothing here
  may reveal anything about those.
*/

export type AreaTechnique = { slug: string; name: string; problems: number; solved: number };

export async function getAreaTechniques(userId: number, area: string) {
  return q<AreaTechnique>(
    `select t.slug, t.name, count(*)::int as problems,
            count(*) filter (where exists (
              select 1 from submissions s
              where s.user_id = $1 and s.problem_id = pt.problem_id and s.verdict = 'OK'))::int as solved
     from techniques t join problem_techniques pt on pt.technique = t.slug
     where t.area = $2
     group by t.slug order by t.ordering`,
    [userId, area],
  );
}

export type TechniqueProblem = {
  id: number;
  source: "cf" | "kattis";
  title: string;
  url: string;
  rating: number | null;
  kattis_difficulty: number | null;
  confidence: "low" | "medium" | "high";
  solved: boolean;
};

export const TECHNIQUE_PAGE = 100;

/** A technique and its problems: unsolved first, then easiest first within each judge. */
export async function getTechnique(userId: number, slug: string) {
  const technique = await one<{ slug: string; name: string; area: string }>(
    "select slug, name, area from techniques where slug = $1",
    [slug],
  );
  if (!technique) return null;
  const problems = await q<TechniqueProblem>(
    `select p.id, p.source, p.title, p.url, p.rating, p.kattis_difficulty,
            s.confidence, x.solved
     from problem_techniques pt
     join problem_solutions s on s.problem_id = pt.problem_id
     join problem_catalog p on p.id = pt.problem_id
     cross join lateral (select exists (
       select 1 from submissions s
       where s.user_id = $1 and s.problem_id = p.id and s.verdict = 'OK') as solved) x
     where pt.technique = $2
       and not exists (select 1 from live_problems l where l.user_id = $1 and l.problem_id = p.id)
     order by x.solved, p.source desc, coalesce(p.rating, p.kattis_difficulty) nulls last, p.id
     limit $3`,
    [userId, slug, TECHNIQUE_PAGE],
  );
  return { technique, problems };
}

export type Hint = {
  techniques: { slug: string; name: string }[];
  outline: string;
  confidence: "low" | "medium" | "high";
  saw_statement: boolean;
};

/** "live" while the user is competing on this problem. Null when there is no hint. */
export async function getHint(userId: number, problemId: number): Promise<Hint | "live" | null> {
  const row = await one<Hint & { live: boolean }>(
    `select s.outline, s.confidence, s.saw_statement,
            (select coalesce(json_agg(json_build_object('slug', t.slug, 'name', t.name)
                                      order by t.area, t.ordering), '[]')
             from problem_techniques pt join techniques t on t.slug = pt.technique
             where pt.problem_id = s.problem_id) as techniques,
            exists (select 1 from live_problems l
                    where l.user_id = $1 and l.problem_id = s.problem_id) as live
     from problem_solutions s
     where s.problem_id = $2 and s.outline is not null`,
    [userId, problemId],
  );
  if (!row) return null;
  const { live, ...hint } = row;
  return live ? "live" : hint;
}
