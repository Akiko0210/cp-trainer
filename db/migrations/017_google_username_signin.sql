-- Google sign-in, and username and password accounts on the live site.

-- Google's account id ("sub"), never the email address, which can change.
alter table users add column if not exists google_id text;
create unique index if not exists users_google_id on users (google_id);

-- It was called email while these accounts were for local testing only.
do $$ begin
  if exists(select from information_schema.columns where table_schema = current_schema()
              and table_name = 'password_logins' and column_name = 'email') then
    alter table password_logins rename column email to username;
  end if;
end $$;

-- Recent sign-in attempts. In the database because serverless instances share no
-- memory. Keys are hashed, so no network addresses are kept here.
create table if not exists auth_limits (
  key       text primary key,
  n         int not null,
  resets_at timestamptz not null
);
