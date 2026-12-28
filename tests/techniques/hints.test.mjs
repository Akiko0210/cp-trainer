/* Hints and technique lists: what they show, and that they stay out of contests. */
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { GET } from "../../src/app/api/problems/[id]/hint/route.ts";
import { getOpenAttempt } from "../../src/lib/queries.ts";
import { getAreaTechniques, getHint, getTechnique } from "../../src/lib/technique-queries.ts";
import { jar } from "../support/next-stubs.mjs";
import { camp, one, pool, problems, q, uniq, user } from "../support/camp.mjs";

after(() => pool.end());
beforeEach(() => jar.clear());

const area = uniq("area");
const technique = uniq("t");
before(() => q("insert into techniques(slug,name,area,ordering) values($1,'Knapsack',$2,0)", [technique, area]));

async function solve(id, { outline = "Fill the bag.", saw = true, confidence = "high" } = {}) {
  await q(
    "insert into problem_solutions(problem_id,status,outline,confidence,saw_statement) values($1,'done',$2,$3,$4)",
    [id, outline, outline && confidence, saw],
  );
  if (outline) await q("insert into problem_techniques values($1,$2)", [id, technique]);
  return id;
}
const solved = async (options) => solve((await problems(1))[0], options);
const listed = async (who) => (await getTechnique(who, technique)).problems.map((p) => p.id);
const ask = async (id) => {
  const res = await GET(new Request("http://localhost/"), { params: Promise.resolve({ id: String(id) }) });
  return { status: res.status, body: await res.json() };
};
async function signIn(id) {
  const token = uniq("session");
  await q("insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [token, id]);
  jar.set("cpt_session", token);
}

test("a hint has its techniques, outline and how sure it is", async () => {
  const problem = await solved({ saw: false, confidence: "low" });
  assert.deepEqual(await getHint(await user(), problem), {
    techniques: [{ slug: technique, name: "Knapsack" }],
    outline: "Fill the bag.",
    confidence: "low",
    saw_statement: false,
  });
});

test("the route: signed out, no hint, bad ID, hint", async () => {
  const [plain] = await problems(1);
  const unknown = await solved({ outline: null });
  const problem = await solved();
  assert.equal((await ask(problem)).status, 401);
  await signIn(await user());
  for (const id of [plain, unknown, "x", "1.5", "9".repeat(30)]) assert.equal((await ask(id)).status, 404, id);
  const { status, body } = await ask(problem);
  assert.equal(status, 200);
  assert.equal(body.outline, "Fill the bag.");
});

test("the area counts my solves, and the list puts unsolved problems first", async () => {
  const me = await user();
  const [a, b] = [await solved(), await solved()];
  await q(
    "insert into submissions(user_id,problem_id,verdict,submitted_at,source,external_submission_id) values($1,$2,'OK',now(),'cf_api',$3)",
    [me, a, randomInt(1, 2 ** 40)],
  );
  const [row] = await getAreaTechniques(me, area);
  assert.equal(row.slug, technique);
  assert.equal(row.solved, 1);
  const { problems: list } = await getTechnique(me, technique);
  assert.equal(list.at(-1).id, a);
  assert.equal(list.at(-1).solved, true);
  assert.ok(list.some((p) => p.id === b && !p.solved));
  assert.equal(await getTechnique(me, "nope"), null);
  assert.deepEqual(await getAreaTechniques(me, "nope"), []);
});

test("an open attempt says whether a hint exists", async () => {
  for (const [problem, want] of [[await solved(), true], [await solved({ outline: null }), false]]) {
    const me = await user();
    await q("insert into attempts(user_id,problem_id,started_at) values($1,$2,now())", [me, problem]);
    assert.equal((await getOpenAttempt(me)).has_hint, want);
  }
});

describe("while competing on a problem, its hint is off", () => {
  /** Each case returns the players and a function that ends the contest. */
  const contests = {
    "virtual contest": async (problem) => {
      const me = await user();
      const set = await one("insert into contest_sets(slug,name,url) values($1,'S','x') returning id", [uniq("s")]);
      await q("insert into contest_set_problems values($1,$2,0)", [set.id, problem]);
      const s = await one("insert into contest_sessions(user_id,set_id,duration_s) values($1,$2,18000) returning id", [me, set.id]);
      return [[me], () => q("update contest_sessions set started_at=now()-interval '5 hours' where id=$1", [s.id])];
    },
    "bootcamp round": async (problem) => {
      const { guild, leader } = await camp();
      const r = await one(
        `insert into camp_rounds(guild_id,title,mode,judge,starts,ends,created_by)
         values($1,'R','solo','cf',now()-interval '1 minute',now()+interval '1 hour',$2) returning id`,
        [guild, leader],
      );
      const e = await one("insert into camp_entries(round_id,name) values($1,'E') returning id", [r.id]);
      await q("insert into camp_players(round_id,entry_id,user_id,name) values($1,$2,$3,'P')", [r.id, e.id, leader]);
      await q("insert into camp_problems values($1,$2,0,'dp')", [r.id, problem]);
      return [[leader], () => q("update camp_rounds set ends=now() where id=$1", [r.id])];
    },
    "open bootcamp round, before submitting anything": async (problem) => {
      const { guild, leader, member } = await camp();
      const r = await one(
        `insert into camp_rounds(guild_id,title,mode,judge,starts,ends,created_by)
         values($1,'R','marathon','cf',now()-interval '1 minute',now()+interval '1 hour',$2) returning id`,
        [guild, leader],
      );
      await q("insert into camp_problems values($1,$2,0,'dp')", [r.id, problem]);
      return [[leader, await member()], () => q("update camp_rounds set ends=now() where id=$1", [r.id])];
    },
    duel: async (problem) => {
      const { guild, leader, member } = await camp();
      const rival = await member();
      const d = await one(
        `insert into duels(guild_id,challenger_id,opponent_id,problem_id,status,expires_at,started_at,deadline_at)
         values($1,$2,$3,$4,'active',now(),now(),now()+interval '1 hour') returning id`,
        [guild, leader, rival, problem],
      );
      return [[leader, rival], () => q("update duels set status='finished',finished_at=now() where id=$1", [d.id])];
    },
    "team duel": async (problem) => {
      const c = await camp();
      const [A, B] = [await c.team(), await c.team()];
      const d = await one(
        `insert into team_duels(guild_id,challenger_team,opponent_team,status,started_at,deadline_at)
         values($1,$2,$3,'active',now(),now()+interval '1 hour') returning id`,
        [c.guild, A.id, B.id],
      );
      await q(
        `insert into team_duel_players(duel_id,user_id,team_id)
           select $1,user_id,team_id from camp_seats where guild_id=$2`,
        [d.id, c.guild],
      );
      await q("insert into team_duel_rounds(duel_id,round_no,problem_id,target_rating,points) values($1,1,$2,1000,1)", [d.id, problem]);
      return [[...A.people, ...B.people], () => q("update team_duels set status='finished',finished_at=now() where id=$1", [d.id])];
    },
    "bullet duel": async (problem) => {
      const { guild, leader, member } = await camp();
      const rival = await member();
      const d = await one(
        `insert into duels(guild_id,challenger_id,opponent_id,status,expires_at,started_at,deadline_at)
         values($1,$2,$3,'active',now(),now(),now()+interval '1 hour') returning id`,
        [guild, leader, rival],
      );
      await q("insert into duel_rounds(duel_id,round_no,problem_id,target_rating,points) values($1,1,$2,1000,1)", [d.id, problem]);
      return [[leader, rival], () => q("update duels set status='finished',finished_at=now() where id=$1", [d.id])];
    },
    "guild contest": async (problem) => {
      const { guild, leader } = await camp();
      const c = await one(
        `insert into guild_contests(guild_id,created_by,name,status,problem_count,rating_min,rating_max,duration_s)
         values($1,$2,'C','active',1,800,900,3600) returning id`,
        [guild, leader],
      );
      await q("insert into guild_contest_players(contest_id,user_id) values($1,$2)", [c.id, leader]);
      await q("insert into guild_contest_problems values($1,$2,0)", [c.id, problem]);
      return [[leader], () => q("update guild_contests set status='finished' where id=$1", [c.id])];
    },
    "battle match": async (problem) => {
      const { guild, leader, member } = await camp();
      const rival = await member();
      const b = await one(
        `insert into battles(guild_id,host_id,name,status,max_players,tier_base,duration_s,starts_at,ends_at)
         values($1,$2,'B','active',4,800,3600,now(),now()+interval '1 hour') returning id`,
        [guild, leader],
      );
      const m = await one(
        `insert into battle_matches(battle_id,tier,target_rating,a_id,b_id,problem_id,deadline_at)
         values($1,1,800,$2,$3,$4,now()+interval '1 hour') returning id`,
        [b.id, leader, rival, problem],
      );
      return [[leader, rival], () => q("update battle_matches set status='finished',finished_at=now() where id=$1", [m.id])];
    },
  };
  for (const [name, start] of Object.entries(contests))
    test(name, async () => {
      const problem = await solved();
      const [players, finish] = await start(problem);
      for (const player of players) {
        await signIn(player);
        const { status, body } = await ask(problem);
        assert.equal(status, 403);
        assert.deepEqual(Object.keys(body), ["error"]);
        assert.ok(!(await listed(player)).includes(problem));
      }
      const outsider = await user();
      assert.notEqual(await getHint(outsider, problem), "live");
      assert.ok((await listed(outsider)).includes(problem));
      await finish();
      for (const player of players) assert.equal((await getHint(player, problem)).outline, "Fill the bag.");
    });
});
