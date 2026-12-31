-- One link per Bootcamp team that adds whoever opens it to the guild and the team.
-- A new table only, so the version already live keeps working while this lands.
-- schema.sql holds the trigger functions that end a link.
create table if not exists camp_team_links (
  team_id bigint primary key references camp_teams on delete cascade,
  code text unique not null,
  expires timestamptz not null default now()+interval '7 days'
);
