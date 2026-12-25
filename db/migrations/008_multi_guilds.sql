-- Membership and role belong to the pair of guild and user. Existing guilds are clubs.

alter table guilds add column if not exists kind text not null default 'club'
  check (kind in ('club', 'icpc_bootcamp'));

create table if not exists guild_memberships (
  guild_id  bigint not null references guilds(id) on delete cascade,
  user_id   bigint not null references users(id) on delete cascade,
  role      text not null default 'member' check (role in ('leader', 'officer', 'member')),
  joined_at timestamptz not null default now(),
  primary key (guild_id, user_id)
);
create index if not exists guild_memberships_user on guild_memberships (user_id, joined_at);

create or replace function notify_standings_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'mastery', 'guild_id', m.guild_id, 'user_id', new.user_id,
    'topic_id', new.topic_id, 'score', new.score, 'estimate', new.rating_estimate
  )::text)
  from guild_memberships m where m.user_id = new.user_id;
  return new;
end;
$$ language plpgsql;

create or replace function notify_solve() returns trigger as $$
begin
  if new.verdict is distinct from 'OK' then return new; end if;
  perform pg_notify('standings', json_build_object(
    'type', 'solve', 'guild_id', m.guild_id, 'user_id', new.user_id,
    'problem_id', new.problem_id
  )::text)
  from guild_memberships m where m.user_id = new.user_id;
  return new;
end;
$$ language plpgsql;

create or replace function notify_roster_change() returns trigger as $$
begin
  perform pg_notify('standings', json_build_object(
    'type', 'roster', 'guild_id', m.guild_id, 'user_id', new.id
  )::text)
  from guild_memberships m where m.user_id = new.id;
  return new;
end;
$$ language plpgsql;

drop trigger if exists users_guild_notify on users;
create trigger users_guild_notify
  after update of ability_estimate, cf_handle on users
  for each row
  when (old.ability_estimate is distinct from new.ability_estimate
        or old.cf_handle is distinct from new.cf_handle)
  execute function notify_roster_change();

create or replace function notify_guild_membership_change() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    perform pg_notify('standings', json_build_object(
      'type', 'membership_revoked', 'guild_id', old.guild_id,
      'recipient_id', old.user_id
    )::text);
  end if;
  perform pg_notify('standings', json_build_object(
    'type', 'roster', 'guild_id', coalesce(new.guild_id, old.guild_id),
    'user_id', coalesce(new.user_id, old.user_id)
  )::text);
  return null;
end;
$$ language plpgsql;

drop trigger if exists guild_membership_notify on guild_memberships;
create trigger guild_membership_notify
  after insert or update of role or delete on guild_memberships
  for each row execute function notify_guild_membership_change();

-- The legacy columns exist on upgraded databases. Moving the rows and
-- retiring those columns in the same transaction makes the migration replayable.
do $$
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'users'::regclass and attname = 'guild_id' and not attisdropped
  ) then
    insert into guild_memberships (guild_id, user_id, role, joined_at)
    select guild_id, id, coalesce(guild_role, 'member'), coalesce(guild_joined_at, now())
    from users where guild_id is not null
    on conflict (guild_id, user_id) do nothing;

    alter table users
      drop column guild_id,
      drop column guild_role,
      drop column guild_joined_at;
  end if;
end;
$$;
