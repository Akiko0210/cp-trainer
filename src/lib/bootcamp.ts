import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, q } from "./db";
import { CF_CONTESTS, cfContestId } from "./cf-contests";
import { guildIdFrom } from "./guild-queries";
import { workerConfigured } from "./env";
import { workerPost } from "./worker";

export type Member = {
  id: number;
  name: string;
  team: number | null;
  captain: boolean;
  linked: boolean;
  /** Has a Kattis key that works, so they can play a Kattis round. */
  kattis: boolean;
  role: string;
  sync: string | null;
  last_run: string | null;
};
export type Team = { id: number; name: string };
export type Invitation = {
  id: number;
  team: number;
  recipient: number;
  expires: string;
};
export type Round = {
  id: number;
  title: string;
  mode: "sprint" | "marathon" | "icpc" | "solo";
  judge: "cf" | "kattis";
  starts: string;
  ends: string;
  topics: string[];
  repeat_weekly: boolean;
  low: number | null;
  high: number | null;
  count: number;
};
export type Score = {
  id: number;
  round_id: number;
  team_id: number | null;
  name: string;
  solves: number;
  firsts: number;
  place: number;
  penalty: number;
  opening: number | null;
  mine: boolean;
  points: number;
};
export type Problem = {
  id: number;
  pos: number;
  title: string;
  topic: string;
  url: string;
  /** Null while a 5-hour round is live: players judge difficulty from the standings. */
  rating: number | null;
};
export type Run = {
  entry: number;
  problem: number;
  player: number;
  member: string;
  verdict: string;
  sent: string;
  minutes: number;
  upsolve: boolean;
};
export type CampData = Awaited<ReturnType<typeof getCamp>>;

export async function getCamp(
  guild: number,
  user: number,
  round: number | null,
  includeAssignments = false,
) {
  const [members, teams, invitations, links, rounds, scores, assignments, history] =
    await Promise.all([
      q<Member>(
        `select u.id,coalesce(u.display_name,u.github_login,u.cf_handle,'Member '||u.id) name,
      s.team_id team,m.role,ss.status as sync,ss.last_run_at last_run,coalesce(s.captain,false) captain,u.cf_handle is not null linked,
      coalesce(k.status<>'Rejected',false) kattis
      from guild_memberships m join users u on u.id=m.user_id
      left join sync_state ss on ss.user_id=u.id and ss.source='cf_api'
      left join camp_rosters s on s.guild_id=m.guild_id and s.user_id=u.id
      left join kattis_connections k on k.user_id=u.id
      where m.guild_id=$1 order by s.joined_at, name`,
        [guild],
      ),
      q<Team>(
        "select id,name from camp_teams where guild_id=$1 and not archived order by name",
        [guild],
      ),
      q<Invitation>(
        `select id,team_id team,user_id recipient,expires from camp_invites
       where guild_id=$1 and expires>now() and (user_id=$2
         or team_id=(select team_id from camp_seats where guild_id=$1 and user_id=$2))`,
        [guild, user],
      ),
      q<{ code: string; expires: string }>(
        `select l.code,l.expires from camp_team_links l join camp_seats s on s.team_id=l.team_id
         where s.guild_id=$1 and s.user_id=$2 and l.expires>now()`,
        [guild, user],
      ),
      q<Round>(
        `select r.id,r.title,r.mode,r.judge,r.starts,r.ends,r.topics,r.repeat_weekly,r.min_rating low,r.max_rating high,
      (select count(*)::int from camp_problems cp where cp.round_id=r.id) count
      from camp_rounds r where guild_id=$1 and not cancelled
      order by case when now()>=starts and now()<ends then 0 when starts>now() then 1 else 2 end,
        abs(extract(epoch from starts-now())),r.id`,
        [guild],
      ),
      q<Score>(
        `select s.id,s.round_id,s.team_id,s.name,s.solves,s.firsts,s.place,s.penalty,s.opening,
        p.user_id is not null mine,
        case when s.team_id is null or (case when s.mode='sprint' then s.firsts else s.solves end)=0
          then 0 when place=1 then 10 when place=2 then 7 when place=3 then 5 else 2 end points
      from camp_scores s left join camp_players p on p.entry_id=s.id and p.user_id=$2
      where s.guild_id=$1 order by s.round_id,s.place,s.name`,
        [guild, user],
      ),
      includeAssignments
        ? q<{
            id: number;
            round_id: number;
            title: string;
            due: string;
            problems: number[];
          }>(
            `select a.id,a.round_id,a.title,a.due,to_json(a.problems) problems from camp_assignments a join camp_rounds r on r.id=a.round_id
         where r.guild_id=$1 and not r.cancelled order by a.due desc`,
            [guild],
          )
        : undefined,
      q<{
        id: number;
        actor: number;
        action: string;
        subject: number;
        reason: string;
        created: string;
      }>(
        `select a.id,actor,action,subject,reason,a.created from camp_audit a
         join guild_memberships m on m.guild_id=a.guild_id and m.user_id=$2
         where a.guild_id=$1 and m.role in ('leader','officer') order by a.id desc limit 30`,
        [guild, user],
      ),
    ]);
  // The guild overview needs scores only. Never fall back to a different round for a deep link.
  const selected = rounds.find((r) => r.id === round);
  const [problems, runs, players] = selected
    ? await Promise.all([
        q<Problem>(
          `select p.id,p.title,p.url,c.pos,c.topic,
        case when r.mode in ('icpc','solo') and now()<r.ends then null else p.rating end rating
      from camp_problems c
      join problem_catalog p on p.id=c.problem_id join camp_rounds r on r.id=c.round_id
      where r.id=$1 and r.guild_id=$2 and r.starts<=now() and not r.cancelled order by pos`,
          [selected.id, guild],
        ),
        q<Run>(
          `select a.entry_id entry,a.problem_id problem,p.user_id player,p.name member,a.verdict,a.sent,
        floor(extract(epoch from a.sent-r.starts)/60)::int minutes,a.sent>=r.ends upsolve
      from camp_attempts a join camp_rounds r on a.round_id=r.id
      join camp_players p on p.round_id=r.id and p.user_id=a.user_id
      where r.id=$1 and r.guild_id=$2 and r.starts<=now() and a.sent>=r.starts
      order by a.sent,a.external_id`,
          [selected.id, guild],
        ),
        q<{ entry: number; player: number; name: string }>(
          `select entry_id entry,user_id player,name from camp_players where round_id=$1 order by name`,
          [selected.id],
        ),
      ])
    : [[], [], []];
  return {
    members,
    teams,
    invitations,
    /** The viewer's own team's invite link, while it works. */
    link: links[0] ?? null,
    rounds,
    scores,
    assignments,
    history,
    problems,
    runs,
    players,
    selected: selected?.id,
    now: Date.now(),
    worker: workerConfigured(),
  };
}

export class CampError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CampError(message);
}
function nameOf(value: unknown) {
  check(
    typeof value === "string" &&
      value.trim().length >= 2 &&
      value.trim().length <= 48 &&
      !value.includes("\0"), // Postgres text cannot store it.
    "Use a name of 2–48 characters.",
  );
  return value.trim();
}
function idOf(value: unknown) {
  const id = guildIdFrom(value);
  check(id, "Select a valid team, member or round.");
  return id;
}
function startOf(value: unknown) {
  const start = new Date(String(value));
  check(
    Number.isFinite(+start) && +start > Date.now(),
    "Select a future start time.",
  );
  return start;
}
type Command = Record<string, unknown>;
/** What an organizer asked for, checked before anything slow or stored happens. */
function planRound(body: Command) {
  const mode = body.mode;
  check(
    mode === "solo" ||
      mode === "icpc" ||
      mode === "marathon" ||
      mode === "sprint",
    "Choose a competition format.",
  );
  const start = startOf(body.start);
  const topics = mode === "marathon" ? body.topics : ["mixed"];
  check(
    Array.isArray(topics) &&
      (mode !== "marathon" ||
        (topics.length === 3 && new Set(topics).size === 3)) &&
      topics.every(
        (t) => typeof t === "string" && /^[a-z0-9 -]{1,40}$/.test(t),
      ),
    "Choose three different topics.",
  );
  const chosen = mode !== "marathon" && body.set ? body.set : null;
  const contest = CF_CONTESTS.find((c) => cfContestId(c.contest) === chosen);
  const set = chosen && !contest ? idOf(chosen) : null;
  const sprint = mode === "sprint";
  const count = Number(body.count);
  check(
    Number.isInteger(count) && count >= (sprint ? 1 : 7) && count <= (sprint ? 100 : 10),
    sprint ? "Choose 1–100 problems." : "Choose 7–10 problems.",
  );
  // The worker watches a sprint for its whole length, so it stays within a day.
  const minutes = mode === "marathon" ? 10080 : sprint ? Number(body.minutes ?? 60) : 300;
  check(
    Number.isInteger(minutes) && minutes >= 1 && (!sprint || minutes <= 1440),
    "Choose a duration of 1–1440 minutes.",
  );
  // Only a random draw has a difficulty to choose. A real contest is used as it was.
  const [low, high] = [body.low, body.high].map((v) =>
    chosen || v == null || v === "" ? null : Number(v),
  );
  check(
    [low, high].every((n) => n === null || (n >= 800 && n <= 3500 && n % 100 === 0)),
    "Choose a difficulty between 800 and 3500, in steps of 100.",
  );
  check(
    (low === null) === (high === null),
    "Enter both a lowest and a highest difficulty, or leave both blank.",
  );
  check(
    low === null || high === null || low <= high,
    "The lowest difficulty can’t be above the highest.",
  );
  return {
    name: nameOf(body.name),
    repeat: mode === "marathon" && body.repeat === true,
    mode, start, topics, set, contest, sprint, count, minutes, low, high,
  };
}

/**
 * The draw skips what a member has submitted to, and the mirror can be half an
 * hour old. Without a worker there is nothing to ask, so the mirror has to do.
 */
async function refreshMembers(guild: number) {
  if (!workerConfigured()) return;
  const { done } = await workerPost<{ done: boolean }>(
    `/guild/${guild}/refresh`,
  ).catch(() => ({ done: false }));
  check(
    done,
    "Couldn’t finish checking everyone’s Codeforces submissions, so no round was created. Try again in a minute.",
  );
}

async function schedule(
  db: PoolClient,
  guild: number,
  user: number,
  plan: ReturnType<typeof planRound>,
) {
  const { mode, set, contest, sprint, count, topics } = plan;
  const {
    rows: [r],
  } = await db.query(
    `insert into camp_rounds(guild_id,title,mode,judge,starts,ends,topics,repeat_weekly,created_by,min_rating,max_rating)
    values($1,$2,$3,$4,$5::timestamptz,$5::timestamptz+$6*interval '1 minute',$7,$8,$9,$10,$11) returning id`,
    [
      guild,
      plan.name,
      mode,
      set ? "kattis" : "cf",
      plan.start,
      plan.minutes,
      topics,
      plan.repeat,
      user,
      plan.low,
      plan.high,
    ],
  );
  if (set) {
    const { rowCount } = await db.query(
      `insert into camp_problems(round_id,problem_id,pos,topic)
      select $1,p.id,row_number() over(order by sp.ordering,p.id),'archive'
      from contest_set_problems sp join problem_catalog p on p.id=sp.problem_id
      join offered_sets s on s.id=sp.set_id
      where sp.set_id=$2 and p.source='kattis' order by sp.ordering,p.id limit $3`,
      [r.id, set, sprint ? count : null],
    );
    check(
      rowCount && (!sprint || rowCount === count),
      "This archive does not have enough problems.",
    );
  } else if (contest) {
    const { rowCount } = await db.query(
      `insert into camp_problems(round_id,problem_id,pos,topic)
      select $1,id,row_number() over(order by external_id),'archive'
      from problem_catalog where source='cf' and contest_id=$2
      order by external_id limit $3`,
      [r.id, contest.contest, sprint ? count : null],
    );
    check(
      rowCount === (sprint ? count : contest.problems),
      `${contest.name} does not have enough problems.`,
    );
  } else {
    await db.query("select camp_draw($1,$2,$3)", [
      r.id,
      topics,
      mode === "marathon" ? 20 : count,
    ]);
  }
  return r.id as number;
}

/** Sprints only. Every other format enters by submitting: camp_enter in schema.sql. */
async function register(
  db: PoolClient,
  round: Round,
  guild: number,
  team: number | null,
) {
  const { rows: players } = await db.query(
    `select u.id,u.cf_handle,coalesce(u.display_name,u.github_login,u.cf_handle,'Member '||u.id) name,
    t.name team_name,coalesce(k.status<>'Rejected',false) kattis
    from users u left join kattis_connections k on k.user_id=u.id
    join camp_seats s on s.guild_id=$1 and s.user_id=u.id
    join camp_teams t on t.id=s.team_id where s.team_id=$2`,
    [guild, team],
  );
  check(players.length, "Join or create a team to compete.");
  check(
    players.every((p) => p.cf_handle),
    "Each entrant needs a linked Codeforces handle.",
  );
  const missing = players.filter((p) => round.judge === "kattis" && !p.kattis);
  check(
    !missing.length,
    `This round is on Kattis, so everyone on the team has to connect Kattis before you can register. Still to connect: ${missing.map((p) => p.name).join(", ")}.`,
  );
  const {
    rows: [entry],
  } = await db.query(
    `insert into camp_entries(round_id,team_id,name) values($1,$2,$3) returning id`,
    [round.id, team, players[0].team_name],
  );
  await db.query(
    `insert into camp_players(round_id,entry_id,user_id,handle,name)
    select $1,$2,* from unnest($3::bigint[],$4::text[],$5::text[])`,
    [
      round.id,
      entry.id,
      players.map((p) => p.id),
      players.map((p) => p.cf_handle),
      players.map((p) => p.name),
    ],
  );
}

async function change(
  db: PoolClient,
  guild: number,
  user: number,
  body: Command,
  plan?: ReturnType<typeof planRound>,
) {
  // All roster writes (including guild departure) lock the same guild first.
  await db.query("select id from guilds where id=$1 for update", [guild]);
  const {
    rows: [me],
  } = await db.query(
    `select m.role,s.team_id,s.captain from guild_memberships m
    join guilds g on g.id=m.guild_id left join camp_rosters s on s.guild_id=m.guild_id and s.user_id=m.user_id
    where m.guild_id=$1 and m.user_id=$2 and g.kind='icpc_bootcamp'`,
    [guild, user],
  );
  check(me, "Join this bootcamp first.");
  const admin = me.role !== "member";
  switch (body.action) {
    case "create": {
      check(!me.team_id, "You already have a team in this guild.");
      const {
        rows: [team],
      } = await db.query(
        "insert into camp_teams(guild_id,name) values($1,$2) returning id",
        [guild, nameOf(body.name)],
      );
      await db.query(
        "insert into camp_seats(guild_id,team_id,user_id,seat) values($1,$2,$3,1)",
        [guild, team.id, user],
      );
      await db.query(
        "delete from camp_invites where guild_id=$1 and user_id=$2",
        [guild, user],
      );
      break;
    }
    case "invite": {
      check(me.team_id, "Join or create a team first.");
      const target = idOf(body.user);
      await db.query(
        "delete from camp_invites where team_id=$1 and expires<=now()",
        [me.team_id],
      );
      const { rowCount } = await db.query(
        `insert into camp_invites(guild_id,team_id,user_id,sender)
        select $1,$2,$3,$4 from guild_memberships m where m.guild_id=$1 and m.user_id=$3
        and not exists(select from camp_seats where guild_id=$1 and user_id=$3)
        and (select count(*) from camp_seats where team_id=$2)+(select count(*) from camp_invites where team_id=$2)<3`,
        [guild, me.team_id, target, user],
      );
      check(rowCount, "Check the open seats and the member’s team status.");
      break;
    }
    case "link": {
      check(me.team_id, "Join or create a team first.");
      const {
        rows: [{ taken }],
      } = await db.query(
        `select (select count(*) from camp_seats where team_id=$1)
          +(select count(*) from camp_invites where team_id=$1 and expires>now()) taken`,
        [me.team_id],
      );
      check(taken < 3, "Your team has no open seats.");
      // Two teammates asking at once share one link. `replace` stops the old one.
      await db.query(
        `insert into camp_team_links(team_id,code) values($1,$2)
        on conflict(team_id) do update set code=excluded.code,expires=excluded.expires
        where $3 or camp_team_links.expires<=now()`,
        [me.team_id, randomBytes(16).toString("base64url"), body.replace === true],
      );
      break;
    }
    case "accept":
    case "decline":
    case "withdraw": {
      const {
        rows: [invite],
      } = await db.query(
        `select * from camp_invites where guild_id=$1 and id=$2 and expires>now() for update`,
        [guild, idOf(body.id)],
      );
      check(
        invite &&
          (body.action === "withdraw"
            ? invite.team_id === me.team_id
            : invite.user_id === user),
        "This invitation is unavailable.",
      );
      if (body.action === "accept") {
        check(!me.team_id, "Leave your current team before joining another.");
        const { rowCount } = await db.query(
          `insert into camp_seats(guild_id,team_id,user_id,seat)
          select $1,$2,$3,n from generate_series(1,3) n
          where not exists(select from camp_seats where team_id=$2 and seat=n)
          order by n limit 1`,
          [guild, invite.team_id, user],
        );
        check(rowCount, "This team is full.");
        await db.query(
          "delete from camp_invites where guild_id=$1 and user_id=$2",
          [guild, user],
        );
      } else
        await db.query("delete from camp_invites where id=$1", [invite.id]);
      break;
    }
    case "leave":
      await db.query(
        "delete from camp_seats where guild_id=$1 and user_id=$2",
        [guild, user],
      );
      break;
    case "remove":
    case "promote":
    case "demote": {
      check(admin, "Organizer access required.");
      const target = idOf(body.user);
      check(target !== user, "Choose another member.");
      const reason = nameOf(body.reason);
      if (body.action === "remove") {
        const { rowCount } = await db.query(
          "delete from camp_seats where guild_id=$1 and team_id=$2 and user_id=$3",
          [guild, idOf(body.team), target],
        );
        check(rowCount, "That seat has already changed.");
      } else {
        check(me.role === "leader", "Only leaders can appoint officers.");
        const { rowCount } = await db.query(
          "update guild_memberships set role=$3 where guild_id=$1 and user_id=$2 and role=$4",
          [
            guild,
            target,
            body.action === "promote" ? "officer" : "member",
            body.action === "promote" ? "member" : "officer",
          ],
        );
        check(rowCount, "Check this member’s current role.");
      }
      await db.query(
        "insert into camp_audit(guild_id,actor,action,subject,reason) values($1,$2,$3,$4,$5)",
        [guild, user, body.action, target, reason],
      );
      break;
    }
    case "assign": {
      check(admin, "Only organizers can publish training.");
      const due = new Date(String(body.due));
      check(
        Number.isFinite(+due) && +due > Date.now(),
        "Pick a future deadline.",
      );
      check(
        Array.isArray(body.problems) &&
          body.problems.length > 0 &&
          body.problems.length <= 100,
        "Select 1–100 problems.",
      );
      const ids = [...new Set(body.problems.map(idOf))];
      const { rowCount } = await db.query(
        `insert into camp_assignments(round_id,title,due,created_by,problems)
        select r.id,$3,$4,$5,$6 from camp_rounds r where r.id=$1 and r.guild_id=$2
        and r.starts<=now() and not r.cancelled and $4<=r.ends+interval '7 days'
        and (select count(*) from camp_problems where round_id=r.id and problem_id=any($6::bigint[]))=cardinality($6)`,
        [idOf(body.id), guild, nameOf(body.name), due, user, ids],
      );
      check(
        rowCount,
        "Choose this round’s problems and a deadline within seven days of its end.",
      );
      break;
    }
    case "schedule":
      check(admin, "Only organizers can schedule events.");
      return schedule(db, guild, user, plan!);
    case "register":
    case "unregister":
    case "reschedule":
    case "cancel": {
      const {
        rows: [round],
      } = await db.query(
        "select * from camp_rounds where guild_id=$1 and id=$2 and not cancelled and starts>clock_timestamp() for update",
        [guild, idOf(body.id)],
      );
      check(
        round,
        body.action === "reschedule"
          ? "This round has already started or was cancelled."
          : "Registration has closed.",
      );
      if (body.action === "reschedule") {
        check(admin, "Only organizers can reschedule events.");
        // The length, problems and registrations stay. A weekly repeat counts from the new end.
        await db.query(
          "update camp_rounds set starts=$2::timestamptz,ends=$2::timestamptz+(ends-starts) where id=$1",
          [round.id, startOf(body.start)],
        );
        // Returned so the route wakes the worker, which sleeps until the start it last read.
        return round.id as number;
      }
      if (body.action === "cancel") {
        check(admin, "Only organizers can cancel events.");
        await db.query(
          "update camp_rounds set cancelled=true,repeat_weekly=false where id=$1",
          [round.id],
        );
      } else {
        check(
          round.mode === "sprint",
          "No registration needed. Submit once the round starts.",
        );
        check(me.captain, "The captain registers your team.");
        if (body.action === "register")
          await register(db, round, guild, me.team_id);
        else
          await db.query(
            `delete from camp_entries e using camp_players p where p.entry_id=e.id and p.round_id=$1 and p.user_id=$2`,
            [round.id, user],
          );
      }
      break;
    }
    default:
      throw new CampError("Unknown action.");
  }
}

export async function updateCamp(guild: number, user: number, body: Command) {
  // Before the transaction, which holds the guild's lock: this can take a while.
  let plan: ReturnType<typeof planRound> | undefined;
  if (body.action === "schedule") {
    const [organizer] = await q(
      "select from guild_memberships where guild_id=$1 and user_id=$2 and role in ('leader','officer')",
      [guild, user],
    );
    check(organizer, "Only organizers can schedule events.");
    plan = planRound(body);
    if (!plan.set && !plan.contest) await refreshMembers(guild);
  }
  const db = await pool.connect();
  try {
    await db.query("begin");
    const selected = await change(db, guild, user, body, plan);
    await db.query(
      "select pg_notify('standings',json_build_object('type','camp','guild_id',$1::bigint)::text)",
      [guild],
    );
    await db.query("commit");

    return { selected };
  } catch (error) {
    await db.query("rollback");
    const code = (error as { code?: string }).code;
    if (code === "23505")
      throw new CampError("That name, invitation or entry already exists.");
    if (code === "P0001")
      throw new CampError(
        `${(error as Error).message} Change the topics, difficulty or number of problems.`,
      );
    throw error;
  } finally {
    db.release();
  }
}
