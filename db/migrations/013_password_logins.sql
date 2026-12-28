-- Email and password sign-in, for local testing only (see passwordSignInEnabled
-- in src/lib/auth.ts). Production never writes here. Its own table, so that a
-- hash can't ride along with a `select` on users.
create table if not exists password_logins (
  user_id    bigint primary key references users(id) on delete cascade,
  email      text not null unique, -- lower case
  hash       text not null,
  created_at timestamptz not null default now()
);
