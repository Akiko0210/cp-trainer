import type { DuelMode } from "./arena-rules";
import {
  attemptsSelect,
  duelSettings,
  type ArenaError,
  type Attempt,
  type DuelOptions,
  type DuelStatus,
} from "./arena-queries";
import { one, q } from "./db";

/*
  Team duels: two Bootcamp teams, one race.

  The rules live in the schema (team_duel_accept, team_duel_settle and
  team_duel_finish), where the worker and this app share them. This module reads
  the state and makes the moves a person can make. Any member may move for their
  team: whoever is on it now while a challenge waits, and whoever is playing once
  it has started.

  Nothing here checks whether someone is busy. Team duels may overlap with every
  other kind of race, and with each other.
*/

export type DuelSide = {
  id: number;
  name: string;
  members: { id: number; name: string }[];
  points: number;
  /** Finished team duels this team has won against the other. */
  wins: number;
};

export type TeamRound = {
  round_no: number;
  points: number;
  opened_at: string;
  won_at: string | null;
  closed_at: string | null;
  winner_team: number | null;
  solver: string | null;
  title: string;
  url: string;
  rating: number | null;
};

export type TeamDuel = {
  id: number;
  mode: DuelMode;
  status: DuelStatus;
  duration_s: number;
  bullet_start_rating: number | null;
  bullet_step: number | null;
  expires_at: string;
  started_at: string | null;
  deadline_at: string | null;
  finished_at: string | null;
  winner_team: number | null;
  finish_reason: "solve" | "forfeit" | "timeout" | null;
  acted_by: string | null;
  challenger: DuelSide;
  opponent: DuelSide;
  draws: number;
  /** Their latest finished duel. No winner is a draw, null is never met. */
  last: { winner: number | null } | null;
  /** The viewer's side, or null for a spectator. */
  my_team: number | null;
  rounds: TeamRound[];
  attempts: Attempt[];
};

export type TeamOption = {
  id: number;
  name: string;
  /** Somebody on it has linked Codeforces, where solves are detected. */
  linked: boolean;
  /** Against the viewer's team. */
  wins: number;
  losses: number;
  draws: number;
};

const person = (u: string) =>
  `coalesce(${u}.display_name, ${u}.github_login, ${u}.cf_handle, 'Member ' || ${u}.id)`;

const side = (role: "challenger" | "opponent") => `
  json_build_object(
    'id', d.${role}_team,
    'name', (select name from camp_teams where id = d.${role}_team),
    'points', (select coalesce(sum(points), 0) from team_duel_rounds r
                where r.duel_id = d.id and r.winner_team = d.${role}_team),
    'wins', h.${role}_wins,
    'members', (select coalesce(json_agg(json_build_object('id', u.id, 'name', ${person("u")})
                                         order by m.seat, u.id), '[]')
      from (select user_id, 0 as seat from team_duel_players
             where duel_id = d.id and team_id = d.${role}_team
            union all
            select user_id, seat from camp_seats
             where team_id = d.${role}_team and d.status = 'pending') m
      join users u on u.id = m.user_id)
  ) as ${role}`;

const ATTEMPTS = attemptsSelect(
  "case when d.mode = 'bullet' then 'Round ' || r.round_no end",
  `team_duels d
   join team_duel_rounds r on r.duel_id = d.id and d.id = $1
   join team_duel_players p on p.duel_id = d.id
   join submissions s on s.problem_id = r.problem_id and s.user_id = p.user_id
     and s.submitted_at between d.started_at and d.deadline_at`,
);

/**
 * What the viewer may see: their team's open challenges, the live duels they are
 * playing, and the guild's latest results. A live duel stays with its players,
 * because its problem would be a spoiler anywhere else.
 */
export async function getTeamDuels(guildId: number, userId: number): Promise<TeamDuel[]> {
  const duels = await q<TeamDuel>(
    `select d.id, d.mode, d.status, d.duration_s, d.bullet_start_rating, d.bullet_step,
            d.expires_at, d.started_at, d.deadline_at, d.finished_at,
            d.winner_team, d.finish_reason, mine.team_id as my_team,
            (select ${person("u")} from users u where u.id = d.acted_by) as acted_by,
            ${side("challenger")}, ${side("opponent")}, h.draws, h.last,
            (select coalesce(json_agg(json_build_object(
                      'round_no', r.round_no, 'points', r.points, 'opened_at', r.opened_at,
                      'won_at', r.won_at, 'closed_at', r.closed_at, 'winner_team', r.winner_team,
                      'solver', ${person("w")}, 'title', p.title, 'url', p.url, 'rating', p.rating)
                    order by r.round_no), '[]')
               from team_duel_rounds r
               join problem_catalog p on p.id = r.problem_id
               left join users w on w.id = r.winner_id
              where r.duel_id = d.id) as rounds
       from team_duels d
       left join lateral (
         select team_id from team_duel_players where duel_id = d.id and user_id = $2
         union all
         select team_id from camp_seats
          where user_id = $2 and d.status = 'pending'
            and team_id in (d.challenger_team, d.opponent_team)
       ) mine on true
       cross join lateral (
         select count(*) filter (where f.winner_team = d.challenger_team)::int as challenger_wins,
                count(*) filter (where f.winner_team = d.opponent_team)::int as opponent_wins,
                count(*) filter (where f.winner_team is null)::int as draws,
                (array_agg(json_build_object('winner', f.winner_team)
                           order by f.finished_at desc, f.id desc))[1] as last
           from team_duels f
          where f.status = 'finished' and f.guild_id = d.guild_id
            and least(f.challenger_team, f.opponent_team) = least(d.challenger_team, d.opponent_team)
            and greatest(f.challenger_team, f.opponent_team) = greatest(d.challenger_team, d.opponent_team)
       ) h
      where d.guild_id = $1
        and (d.status in ('pending', 'active') and mine.team_id is not null
             or d.id in (select id from team_duels where guild_id = $1 and status = 'finished'
                          order by finished_at desc, id desc limit 12))
      order by d.status = 'finished', d.status = 'pending', d.finished_at desc, d.id desc`,
    [guildId, userId],
  );
  return Promise.all(
    duels.map(async (d) => ({
      ...d,
      attempts: d.status === "active" ? await q<Attempt>(ATTEMPTS, [d.id]) : [],
    })),
  );
}

/** The viewer's team, and the teams it could challenge. */
export async function getChallengeable(
  guildId: number,
  userId: number,
): Promise<{ team: { id: number; name: string } | null; teams: TeamOption[] }> {
  const team = await myTeam(guildId, userId);
  if (!team) return { team: null, teams: [] };
  const teams = await q<TeamOption>(
    `select t.id, t.name,
            exists (select from camp_seats s join users u on u.id = s.user_id
                     where s.team_id = t.id and u.cf_handle is not null) as linked,
            count(d.id) filter (where d.winner_team = $2)::int as wins,
            count(d.id) filter (where d.winner_team = t.id)::int as losses,
            count(d.id) filter (where d.winner_team is null)::int as draws
       from camp_teams t
       left join team_duels d on d.status = 'finished'
         and $2::bigint in (d.challenger_team, d.opponent_team)
         and t.id in (d.challenger_team, d.opponent_team)
      where t.guild_id = $1 and not t.archived and t.id <> $2
      group by t.id order by lower(t.name)`,
    [guildId, team.id],
  );
  return { team, teams };
}

const myTeam = (guildId: number, userId: number) =>
  one<{ id: number; name: string }>(
    `select t.id, t.name from camp_seats s join camp_teams t on t.id = s.team_id
      where s.guild_id = $1 and s.user_id = $2`,
    [guildId, userId],
  );

type Moved = { id: number; status: DuelStatus };

export async function createTeamDuel(
  guildId: number,
  userId: number,
  opponentTeam: number,
  opts: DuelOptions,
): Promise<Moved | ArenaError> {
  const settings = duelSettings(opts);
  if ("error" in settings) return settings;
  const { team, teams } = await getChallengeable(guildId, userId);
  if (!team) return { error: "Join or create a team first." };
  const opponent = teams.find((t) => t.id === opponentTeam);
  if (!opponent) return { error: "Pick another team in this Bootcamp." };
  if (!opponent.linked) return { error: unlinked(opponent.name) };
  const linked = await one(
    `select 1 from camp_seats s join users u on u.id = s.user_id
      where s.team_id = $1 and u.cf_handle is not null limit 1`,
    [team.id],
  );
  if (!linked) return { error: unlinked(team.name) };
  const row = await one<Moved>(
    `insert into team_duels (guild_id, challenger_team, opponent_team, challenged_by,
                             mode, duration_s, bullet_start_rating, bullet_step)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict do nothing returning id, status`,
    [guildId, team.id, opponent.id, userId, opts.mode, settings.durationS, settings.startRating, settings.step],
  );
  return row ?? { error: "Your team already sent this challenge. It's waiting for an answer." };
}

const unlinked = (team: string) =>
  `Nobody on ${team} has linked Codeforces yet, and solves are detected there.`;

export async function acceptTeamDuel(duelId: number, userId: number): Promise<Moved | ArenaError> {
  const row = await one<{ result: string }>("select team_duel_accept($1, $2) as result", [
    duelId,
    userId,
  ]);
  switch (row?.result) {
    case "started":
      return { id: duelId, status: "active" };
    case "not_yours":
      return { error: "That challenge isn't yours to answer." };
    case "unlinked":
      return { error: "Each team needs someone with a linked Codeforces handle." };
    case "no_problem":
      return { error: "There's no problem left near that level that nobody on either team has tried." };
    default:
      return { error: "That challenge is gone." };
  }
}

/** Decline for the team that was asked, or withdraw for the team that asked. */
async function close(
  duelId: number,
  userId: number,
  role: "challenger" | "opponent",
  status: "cancelled" | "declined",
): Promise<Moved | ArenaError> {
  const row = await one<Moved>(
    `update team_duels d set status = $3, acted_by = $2
      where d.id = $1 and d.status = 'pending'
        and exists (select from camp_seats s where s.team_id = d.${role}_team and s.user_id = $2)
      returning d.id, d.status`,
    [duelId, userId, status],
  );
  return row ?? { error: "That challenge is gone, or isn't yours to answer." };
}
export const declineTeamDuel = (duelId: number, userId: number) =>
  close(duelId, userId, "opponent", "declined");
export const cancelTeamDuel = (duelId: number, userId: number) =>
  close(duelId, userId, "challenger", "cancelled");

export async function concedeTeamDuel(duelId: number, userId: number): Promise<Moved | ArenaError> {
  const row = await one<Moved>(
    `with done as (
       update team_duels d
          set status = 'finished', finish_reason = 'forfeit', finished_at = now(), acted_by = $2,
              winner_team = case p.team_id when d.challenger_team then d.opponent_team
                                           else d.challenger_team end
         from team_duel_players p
        where d.id = $1 and d.status = 'active' and p.duel_id = d.id and p.user_id = $2
       returning d.id, d.status),
     closed as (
       update team_duel_rounds r set closed_at = now()
         from done where r.duel_id = done.id and r.closed_at is null)
     select id, status from done`,
    [duelId, userId],
  );
  return row ?? { error: "That duel isn't live, or you're not in it." };
}

export async function playingTeamDuel(duelId: number, userId: number): Promise<boolean> {
  return !!(await one(
    `select 1 from team_duels d join team_duel_players p on p.duel_id = d.id
      where d.id = $1 and d.status = 'active' and p.user_id = $2`,
    [duelId, userId],
  ));
}
