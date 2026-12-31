import type { Pool, PoolClient } from "pg";
import { pool } from "./db";

/*
  Team links: one address that takes someone onto a Bootcamp team, joining the
  guild on the way if they aren't in it. Anyone on the team can share it
  (updateCamp's "link"), and the schema ends it when the team fills up or someone
  leaves. Whoever holds the code can join, so nothing here lists codes.
*/

export type TeamLink = {
  guild_id: number;
  team_id: number;
  guild: string;
  slug: string;
  team: string;
  members: string[];
  /** Seats held by a pending invitation to someone else. */
  held: number;
  live: boolean;
  /** The viewer is on this team already. */
  mine: boolean;
  /** The team they are on instead, in the same guild. */
  other_team: string | null;
};

/** What a link leads to, for this viewer. Null when no team has this code. */
export async function getTeamLink(
  code: string,
  user: number,
  db: Pool | PoolClient = pool,
): Promise<TeamLink | null> {
  const { rows } = await db.query<TeamLink>(
    `select g.id guild_id,t.id team_id,g.name guild,g.slug,t.name team,l.expires>now() live,
      array(select coalesce(u.display_name,u.github_login,u.cf_handle,'Member '||u.id)
        from camp_seats s join users u on u.id=s.user_id where s.team_id=t.id
        order by s.joined_at,s.user_id) members,
      (select count(*) from camp_invites i
        where i.team_id=t.id and i.expires>now() and i.user_id<>$2) held,
      coalesce(own.id=t.id,false) mine,
      case when own.id<>t.id then own.name end other_team
    from camp_team_links l join camp_teams t on t.id=l.team_id join guilds g on g.id=t.guild_id
    left join camp_seats s on s.guild_id=g.id and s.user_id=$2
    left join camp_teams own on own.id=s.team_id
    where l.code=$1 and not t.archived`,
    [code, user],
  );
  return rows[0] ?? null;
}

/** Why this viewer can't join, or null. The page and the join both ask here, so they can't disagree. */
export function teamLinkProblem(link: TeamLink | null): string | null {
  if (!link)
    return "This link doesn’t work. It may have been replaced, or the team may be gone. Ask your teammate for a new one.";
  if (link.mine) return null;
  if (link.members.length >= 3) return `${link.team} is full.`;
  if (!link.live) return `This link to ${link.team} has ended. Ask your teammate for a new one.`;
  if (link.other_team)
    return `You’re already on ${link.other_team} in this guild. Leave that team first, then open this link again.`;
  if (link.members.length + link.held >= 3)
    return `The open seats on ${link.team} are held for people already invited. Ask your teammate to withdraw an invitation.`;
  return null;
}

/** Joins the guild and the team together, or neither. */
export async function joinTeam(
  user: number,
  code: string,
): Promise<{ guild: number } | { error: string; unlinked?: true }> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    // The lock every roster change takes. The next statement then sees what its
    // last holder did, so two people can't take one seat.
    await db.query(
      `select id from guilds where id=(select t.guild_id from camp_team_links l
        join camp_teams t on t.id=l.team_id where l.code=$1) for update`,
      [code],
    );
    const link = await getTeamLink(code, user, db);
    const problem = teamLinkProblem(link);
    if (!link || problem) {
      await db.query("rollback");
      return { error: problem! };
    }
    if (!link.mine) {
      const { rowCount: linked } = await db.query(
        "select from users where id=$1 and cf_handle is not null",
        [user],
      );
      if (!linked) {
        await db.query("rollback");
        return { error: "Link your Codeforces handle before you join a team.", unlinked: true };
      }
      await db.query(
        `insert into guild_memberships(guild_id,user_id,role) values($1,$2,'member')
        on conflict(guild_id,user_id) do nothing`,
        [link.guild_id, user],
      );
      await db.query(
        `insert into camp_seats(guild_id,team_id,user_id,seat)
        select $1,$2,$3,n from generate_series(1,3) n
        where not exists(select from camp_seats where team_id=$2 and seat=n)
        order by n limit 1`,
        [link.guild_id, link.team_id, user],
      );
      await db.query("delete from camp_invites where guild_id=$1 and user_id=$2", [
        link.guild_id,
        user,
      ]);
      await db.query(
        "select pg_notify('standings',json_build_object('type','camp','guild_id',$1::bigint)::text)",
        [link.guild_id],
      );
    }
    await db.query("commit");
    return { guild: link.guild_id };
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    db.release();
  }
}
