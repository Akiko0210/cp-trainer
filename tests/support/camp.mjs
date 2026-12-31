/*
  Fixtures for the Bootcamp tests. Every test builds its own guild, so tests
  share a database without seeing each other's rows.
*/
import { randomBytes } from "node:crypto";
import { pool, q, one, DATABASE_URL } from "../../src/lib/db.ts";
import { getCamp, updateCamp } from "../../src/lib/bootcamp.ts";

const { hostname, pathname } = new URL(DATABASE_URL);
if (!["localhost", "127.0.0.1"].includes(hostname) || !pathname.endsWith("_test"))
  throw new Error("Point DATABASE_URL at a disposable, migrated, local database named *_test.");

export { pool, q, one };
export const uniq = (prefix = "x") => prefix + randomBytes(5).toString("hex");
export const inHours = (n) => new Date(Date.now() + n * 3600_000).toISOString();

export async function user({ handle = uniq("cf_"), name = uniq("Member ") } = {}) {
  const row = await one(
    "insert into users(display_name,cf_handle,github_login) values($1,$2,$3) returning id",
    [name, handle, uniq("gh_")],
  );
  return row.id;
}

/** A saved Kattis key. The credentials are junk: only the worker ever reads them. */
export const connectKattis = (id, status = "Verified") =>
  q(
    `insert into kattis_connections(user_id,credentials,status) values($1,'x',$2)
     on conflict(user_id) do update set status=excluded.status`,
    [id, status],
  );

export async function join(guild, id, role = "member", joined = "10 days") {
  await q(
    "insert into guild_memberships(guild_id,user_id,role,joined_at) values($1,$2,$3,now()-$4::interval)",
    [guild, id, role, joined],
  );
  return id;
}

/** A bootcamp with a leader. `act(who, action, fields)` is what the API route calls. */
export async function camp(kind = "icpc_bootcamp") {
  const { id: guild } = await one(
    "insert into guilds(slug,name,kind,invite_code) values($1,'Test camp',$2,$1) returning id",
    [uniq("g"), kind],
  );
  const leader = await join(guild, await user(), "leader");
  const act = (who, action, fields = {}) => updateCamp(guild, who, { action, ...fields });
  const view = (who, round = null) => getCamp(guild, who, round, true);
  const member = async (options, role) => join(guild, await user(options), role);

  async function invite(captain, friend) {
    await act(captain, "invite", { user: friend });
    return (await view(friend)).invitations.find((i) => i.recipient === friend).id;
  }
  /** A full team of three. The first member is the captain. */
  async function team(name = uniq("Team "), ids = null) {
    const people = ids ?? [await member(), await member(), await member()];
    await act(people[0], "create", { name });
    for (const friend of people.slice(1))
      await act(friend, "accept", { id: await invite(people[0], friend) });
    const { team } = (await view(people[0])).members.find((m) => m.id === people[0]);
    return { id: team, name, people, captain: people[0] };
  }
  const round = async (mode, fields = {}) =>
    (
      await act(leader, "schedule", {
        mode,
        name: "Round " + mode,
        start: inHours(24),
        count: 8,
        ...fields,
      })
    ).selected;
  return { guild, leader, act, view, member, invite, team, round };
}

/** Codeforces problems the draw may pick. Returns their ids in rating order. */
export async function problems(count, tags = ["dp"], { rating = 1000, active = true } = {}) {
  const key = uniq("p");
  const rows = await q(
    `insert into problem_catalog(external_id,title,url,contest_id,rating,tags,active)
     select $1||n,'Problem '||n,'https://codeforces.com/problemset/problem/1/A',1,$2::int+n,$3,$4
       from generate_series(1,$5::int) n returning id,rating`,
    [key, rating, tags, active, count],
  );
  return rows.sort((a, b) => a.rating - b.rating).map((r) => r.id);
}

/** One Codeforces problem per rating given, with these tags. Returns ids in the same order. */
export async function rated(tags, ratings) {
  const key = uniq("r");
  const rows = await q(
    `insert into problem_catalog(external_id,title,url,contest_id,rating,tags)
     select $1||n,'Problem '||n,'https://codeforces.com/problemset/problem/1/A',1,r,$2
       from unnest($3::int[]) with ordinality t(r,n) order by n returning id`,
    [key, tags, ratings],
  );
  return rows.map((r) => r.id);
}

/** Put a scheduled round's start `minutes` ago, keeping its length. */
export async function startAgo(id, minutes) {
  await q(
    `update camp_rounds set starts=now()-$2*interval '1 minute',
       ends=now()-$2*interval '1 minute'+(ends-starts) where id=$1`,
    [id, minutes],
  );
}

let submission = Date.now() * 100;
/** Mirror a Codeforces submission `minute` minutes into the round, as the worker would. */
export async function submit(round, who, problem, minute, verdict = "OK", { external, source = "cf_api" } = {}) {
  const id = external ?? ++submission;
  await q(
    `insert into submissions(user_id,problem_id,submitted_at,verdict,source,external_submission_id)
     select $1,$2,starts+$3*interval '1 minute',$4,$5,$6 from camp_rounds where id=$7`,
    [who, problem, minute, verdict, source, id, round],
  );
  return id;
}

export const scoresOf = (round) =>
  q(
    `select team_id team,name,solves,firsts,penalty,opening,place from camp_scores
      where round_id=$1 order by place,name`,
    [round],
  );
export const problemsOf = async (round) =>
  (await q("select problem_id id from camp_problems where round_id=$1 order by pos", [round])).map((r) => r.id);
