export const GUILD_KINDS = {
  club: "Club",
  icpc_bootcamp: "ICPC Bootcamp",
} as const;

export type GuildKind = keyof typeof GUILD_KINDS;
