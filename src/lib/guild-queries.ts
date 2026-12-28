import { cookies } from "next/headers";
import { cache } from "react";
import type { PoolClient } from "pg";
import { newInviteCode } from "./auth";
import { one, pool, q } from "./db";
import type { GuildKind } from "./guild-kind";

export const ACTIVE_GUILD_COOKIE = "cp_active_guild";
export type GuildRole = "leader" | "officer" | "member";

export type Guild = {
  id: number;
  slug: string;
  name: string;
  tagline: string | null;
  kind: GuildKind;
  invite_code: string;
  created_by: number | null;
  member_count: number;
  linked_count: number;
  my_role: GuildRole | null;
};

export type GuildMembership = Pick<
  Guild,
  "id" | "slug" | "name" | "tagline" | "kind" | "member_count" | "my_role"
>;

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

// LEFT JOIN lets an invite page describe a guild before the viewer joins it.
const guildSelect = `
  select g.*,
         (select count(*) from guild_memberships m where m.guild_id = g.id)::int as member_count,
         (select count(*) from guild_memberships m join users u on u.id = m.user_id
           where m.guild_id = g.id and u.cf_handle is not null)::int as linked_count,
         me.role as my_role
  from guilds g
  left join guild_memberships me on me.guild_id = g.id and me.user_id = $1`;

export function guildIdFrom(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** A browser preference chooses the active guild. The membership row authorizes it. */
export const getMyGuild = cache(async (userId: number): Promise<Guild | null> => {
  const preferred = guildIdFrom((await cookies()).get(ACTIVE_GUILD_COOKIE)?.value);
  return one<Guild>(
    `${guildSelect} where me.user_id is not null
      order by (g.id = $2) desc nulls last, me.joined_at, g.id limit 1`,
    [userId, preferred],
  );
});

export function getGuildMembership(userId: number, guildId: number): Promise<Guild | null> {
  return one<Guild>(
    `${guildSelect} where me.user_id is not null and g.id = $2`,
    [userId, guildId],
  );
}

/** Explicit scope keeps a request from an older tab in the guild it was showing. */
export function getRequestGuild(userId: number, req: Request): Promise<Guild | null> {
  const requested = new URL(req.url).searchParams.get("guild");
  if (requested === null) return getMyGuild(userId);
  const id = guildIdFrom(requested);
  return id === null ? Promise.resolve(null) : getGuildMembership(userId, id);
}

export function listMyGuilds(userId: number): Promise<GuildMembership[]> {
  return q<GuildMembership>(
    `select g.id, g.slug, g.name, g.tagline, g.kind, m.role as my_role,
            (select count(*) from guild_memberships c where c.guild_id = g.id)::int
              as member_count
       from guild_memberships m join guilds g on g.id = m.guild_id
      where m.user_id = $1 order by lower(g.name), g.id`,
    [userId],
  );
}

export function getGuildByCode(code: string, userId: number): Promise<Guild | null> {
  return one<Guild>(`${guildSelect} where upper(g.invite_code) = $2 order by g.id limit 1`, [userId, code.trim().toUpperCase()]);
}

/** `unlinked`: they need a Codeforces handle first. */
export type GuildError = { error: string; unlinked?: true };
const UNLINKED: GuildError = {
  error: "Link your Codeforces handle before you create or join a guild.",
  unlinked: true,
};

export async function createGuild(
  userId: number,
  name: string,
  kind: GuildKind,
  tagline?: string,
): Promise<Guild | GuildError> {
  if (!(await one("select from users where id = $1 and cf_handle is not null", [userId]))) {
    return UNLINKED;
  }
  const base = slugify(name) || "guild";
  // Retry an invite or slug collision using the database's uniqueness check.
  for (let suffix = 1; suffix <= 10; suffix++) {
    const slug = suffix === 1 ? base : `${base}-${suffix}`;
    const member = await one<{ guild_id: number }>(
      `with created as (
         insert into guilds (slug, name, tagline, invite_code, created_by, kind)
         values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning id
       )
       insert into guild_memberships (guild_id, user_id, role)
       select id, $5, 'leader' from created returning guild_id`,
      [slug, name, tagline || null, newInviteCode(), userId, kind],
    );
    if (member) return (await getGuildMembership(userId, member.guild_id))!;
  }
  return { error: "Try a different guild name." };
}

async function changeMembership<T>(change: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await change(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function joinByCode(userId: number, code: string): Promise<Guild | GuildError> {
  const id = await changeMembership(async (client) => {
    // Serialize joins and departures for a guild, including when it is empty.
    const { rows: [guild] } = await client.query<{ id: number }>(
      "select id from guilds where upper(invite_code) = $1 order by id limit 1 for update",
      [code.trim().toUpperCase()],
    );
    if (!guild) return null;
    // Someone already in the guild keeps their place without a handle.
    const { rowCount: allowed } = await client.query(
      `select from users u where u.id = $2 and (u.cf_handle is not null or exists (
         select from guild_memberships where guild_id = $1 and user_id = $2))`,
      [guild.id, userId],
    );
    if (!allowed) return UNLINKED;
    await client.query(
      `insert into guild_memberships (guild_id, user_id, role)
       select $1, $2, case when exists (
         select 1 from guild_memberships where guild_id = $1
       ) then 'member' else 'leader' end
       on conflict (guild_id, user_id) do nothing`,
      [guild.id, userId],
    );
    return guild.id;
  });
  if (id !== null && typeof id === "object") return id;
  return (id === null ? null : await getGuildMembership(userId, id)) ??
    { error: "No guild has that invite code." };
}

export async function leaveGuild(userId: number, guildId: number): Promise<void> {
  await changeMembership(async (client) => {
    await client.query("select id from guilds where id = $1 for update", [guildId]);
    const { rows: [member] } = await client.query<{ role: GuildRole }>(
      "delete from guild_memberships where guild_id = $1 and user_id = $2 returning role",
      [guildId, userId],
    );
    if (member?.role === "leader") {
      await client.query(
        `update guild_memberships set role = 'leader'
         where guild_id = $1 and user_id = (
           select user_id from guild_memberships where guild_id = $1
           order by case role when 'officer' then 0 else 1 end, joined_at, user_id
           limit 1
         )`,
        [guildId],
      );
    }
  });
}

export async function rotateInviteCode(guildId: number, userId: number): Promise<string | null> {
  const row = await one<{ invite_code: string }>(
    `update guilds set invite_code = $3 where id = $1 and exists (
       select 1 from guild_memberships where guild_id = $1 and user_id = $2
         and role in ('leader', 'officer')
     ) returning invite_code`,
    [guildId, userId, newInviteCode()],
  );
  return row?.invite_code ?? null;
}

// ---------- leaderboards ----------

export type Standing = {
  user_id: number;
  display_name: string | null;
  github_login: string | null;
  avatar_url: string | null;
  cf_handle: string | null;
  cf_rating: number | null;
  role: string;
  // the ranked value; its meaning depends on the board
  value: number | null;
  // supporting numbers shown alongside
  solved_30d: number;
  streak: number;
  se: number | null;
  trend: number | null;
  crowns: number;
  linked: boolean;
};

export type Board = "elo" | "streak" | "solved";

/*
  Streak and 30-day volume for every member, defined exactly as the dashboard
  defines them for one person — inlined as CTEs so a board is one round trip.
*/
const ACTIVITY_CTES = `
  recent as (
    select s.user_id,
           count(distinct s.problem_id) filter (
             where s.verdict = 'OK' and s.submitted_at > now() - interval '30 days'
           )::int as solved_30d
    from submissions s group by s.user_id
  ),
  act as (
    select user_id, submitted_at::date as d from submissions
    union select user_id, started_at::date from attempts
  ),
  runs as (
    select user_id, d,
           d - (row_number() over (partition by user_id order by d))::int
               * interval '1 day' as grp
    from (select distinct user_id, d from act) x
  ),
  spans as (
    select user_id, max(d) as end_d, count(*)::int as len
    from runs group by user_id, grp
  ),
  st as (
    select user_id,
           coalesce(max(len) filter (where end_d >= current_date - 1), 0) as current
    from spans group by user_id
  ),
  -- How many category crowns each member currently holds. Shown on every board
  -- because it's the most interesting single fact about a guild member.
  crown as (
    select user_id, count(*)::int as crowns from (
      select tm.user_id,
             row_number() over (
               partition by tm.topic_id order by tm.rating_estimate desc nulls last
             ) as rn
      from topic_mastery tm
      join topics t on t.id = tm.topic_id
      join guild_memberships m on m.user_id = tm.user_id and m.guild_id = $1
      where t.division = 'Category'
        and tm.rating_estimate is not null
    ) r where rn = 1 group by user_id
  )`;

/**
 * Guild standings. `board` picks what members are ranked by; `categorySlug`
 * narrows the ability board to one area.
 *
 * Members who haven't linked a Codeforces handle yet still appear (a roster
 * that hides half its people is worse than one with pending rows) but sort
 * last, flagged as unlinked.
 */
export async function getStandings(
  guildId: number,
  board: Board = "elo",
  categorySlug?: string,
): Promise<Standing[]> {
  const value =
    board === "streak"
      ? "st.current"
      : board === "solved"
        ? "recent.solved_30d"
        : categorySlug
          ? "tm.rating_estimate"
          : "u.ability_estimate";

  return q<Standing>(
    `with ${ACTIVITY_CTES}
     select u.id as user_id, u.display_name, u.github_login, u.avatar_url,
            u.cf_handle, u.cf_rating, m.role,
            ${value} as value,
            coalesce(recent.solved_30d, 0) as solved_30d,
            coalesce(st.current, 0)::int as streak,
            ${categorySlug ? "tm.estimate_se" : "u.ability_se"} as se,
            ${categorySlug ? "tm.trend" : "null::int"} as trend,
            coalesce(crown.crowns, 0) as crowns,
            (u.cf_handle is not null) as linked
     from guild_memberships m
     join users u on u.id = m.user_id
     left join recent on recent.user_id = u.id
     left join st on st.user_id = u.id
     left join crown on crown.user_id = u.id
     ${
       categorySlug
         ? `left join topics t on t.slug = $2
            left join topic_mastery tm on tm.topic_id = t.id and tm.user_id = u.id`
         : ""
     }
     where m.guild_id = $1
     order by (u.cf_handle is null), ${value} desc nulls last, u.id`,
    categorySlug ? [guildId, categorySlug] : [guildId],
  );
}

// ---------- champions ----------

export type Champion = {
  category_slug: string;
  rank: number;
  user_id: number;
  display_name: string | null;
  github_login: string | null;
  avatar_url: string | null;
  cf_handle: string | null;
  estimate: number | null;
  score: number | null;
  contenders: number;
};

export type CategoryChampions = {
  category_slug: string;
  /** Best first, at most three. Empty when nobody has an estimate here yet. */
  members: Champion[];
  /** Where the viewer sits in this area — null if they have no estimate yet. */
  you: Champion | null;
};

/**
 * Who is strongest in each area of the guild — the headline question a guild
 * exists to answer. Top three per category, plus how many members have an
 * estimate there at all, so a "champion" of one is labelled honestly.
 *
 * Ranked on the per-topic Rasch estimate rather than the 0–100 heat score: heat
 * decays when you stop practising, and "strongest in Graphs" should not change
 * hands because the holder took a fortnight off.
 */
export async function getChampions(
  guildId: number,
  meId: number,
): Promise<CategoryChampions[]> {
  const rows = await q<Champion>(
    `with ranked as (
       select replace(t.slug, 'cat-', '') as category_slug,
              u.id as user_id, u.display_name, u.github_login, u.avatar_url,
              u.cf_handle,
              tm.rating_estimate as estimate, tm.score,
              row_number() over (
                partition by t.id order by tm.rating_estimate desc nulls last, u.id
              )::int as rank,
              count(*) over (partition by t.id)::int as contenders
       from guild_memberships m
       join users u on u.id = m.user_id
       join topic_mastery tm on tm.user_id = u.id
       join topics t on t.id = tm.topic_id
       where m.guild_id = $1 and t.division = 'Category'
         and tm.rating_estimate is not null
     )
     -- The viewer's own row comes back even when they're nowhere near the
     -- podium: "Mira holds Graphs, you're 4th of 6" is the useful sentence, and
     -- fetching it separately would let the two halves disagree mid-update.
     select * from ranked where rank <= 3 or user_id = $2
     order by category_slug, rank`,
    [guildId, meId],
  );

  const byCategory = new Map<string, CategoryChampions>();
  for (const row of rows) {
    let entry = byCategory.get(row.category_slug);
    if (!entry) {
      entry = { category_slug: row.category_slug, members: [], you: null };
      byCategory.set(row.category_slug, entry);
    }
    if (row.rank <= 3) entry.members.push(row);
    if (row.user_id === meId) entry.you = row;
  }
  return [...byCategory.values()];
}

export type GuildActivity = {
  user_id: number;
  display_name: string | null;
  avatar_url: string | null;
  title: string | null;
  url: string | null;
  rating: number | null;
  submitted_at: string;
};

/** Recent solves across the guild — the live ticker's backing data. */
export async function getGuildActivity(
  guildId: number,
  limit = 12,
): Promise<GuildActivity[]> {
  return q<GuildActivity>(
    `select u.id as user_id, u.display_name, u.avatar_url,
            p.title, p.url, p.rating, s.submitted_at
     from submissions s
     join guild_memberships m on m.user_id = s.user_id and m.guild_id = $1
     join users u on u.id = s.user_id
     left join problem_catalog p on p.id = s.problem_id
     where s.verdict = 'OK'
     order by s.submitted_at desc
     limit $2`,
    [guildId, limit],
  );
}

/**
 * The viewer's own position, for the nav chip that follows them around the app:
 * overall rank, roster size, and how many crowns they hold.
 */
export type MyStanding = {
  rank: number | null;
  members: number;
  crowns: number;
};

export async function getMyStanding(
  guildId: number,
  userId: number,
): Promise<MyStanding> {
  const row = await one<{
    rank: number | null;
    members: number;
    crowns: number;
  }>(
    `with ranked as (
       select u.id,
              rank() over (order by u.ability_estimate desc nulls last)::int as rank
       from guild_memberships m join users u on u.id = m.user_id
       where m.guild_id = $1
     ),
     crown as (
       select count(*)::int as crowns from (
         select tm.user_id,
                row_number() over (
                  partition by tm.topic_id order by tm.rating_estimate desc nulls last
                ) as rn
         from topic_mastery tm
         join topics t on t.id = tm.topic_id
         join guild_memberships m on m.user_id = tm.user_id and m.guild_id = $1
         where t.division = 'Category'
           and tm.rating_estimate is not null
       ) r where rn = 1 and user_id = $2
     )
     select (select rank from ranked where id = $2) as rank,
            (select count(*)::int from ranked) as members,
            (select crowns from crown) as crowns`,
    [guildId, userId],
  );
  return {
    rank: row?.rank ?? null,
    members: row?.members ?? 0,
    crowns: row?.crowns ?? 0,
  };
}
