import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { one } from "./db";

/*
  Username and password accounts.

  No email address is involved, so a forgotten password can't be reset. Members
  are told to connect Google or GitHub as a second way in.
*/

const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const USERNAME_HINT = "Use a username of 3–20 letters, numbers, - or _.";
export const PASSWORD_HINT = "Use a password of 8–200 characters.";

export function validUsername(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_-]{3,20}$/i.test(value);
}

export function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.length >= 8 && value.length <= 200;
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, COST, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password, salt)).toString("base64url")}`;
}

async function matches(password: string, hash: string | undefined): Promise<boolean> {
  // No hash does the same work, so timing doesn't say which usernames exist.
  const [salt, key] = (hash ?? "").split(".").map((part) => Buffer.from(part, "base64url"));
  const given = await derive(password, salt);
  return !!hash && timingSafeEqual(given, key);
}

/** The value, or null when a unique column already holds it. */
async function unlessTaken<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return null;
    throw error;
  }
}

/** Returns the new user's id, or null when the username is taken. */
export async function createPasswordUser(username: string, password: string): Promise<number | null> {
  // One statement, so a taken username leaves no user behind.
  const row = await unlessTaken(
    one<{ user_id: number }>(
      `with created as (
         insert into users (display_name, last_seen_at) values ($1, now()) returning id
       )
       insert into password_logins (user_id, username, hash)
       select id, lower($1), $2 from created returning user_id`,
      [username, await hashPassword(password)],
    ),
  );
  return row?.user_id ?? null;
}

/** Add a username and password to an account. False when the username is taken or it has one. */
export async function addPassword(userId: number, username: string, password: string): Promise<boolean> {
  return !!(await unlessTaken(
    one(
      "insert into password_logins (user_id, username, hash) values ($1, lower($2), $3) returning user_id",
      [userId, username, await hashPassword(password)],
    ),
  ));
}

export async function checkPassword(username: string, password: string): Promise<number | null> {
  const row = await one<{ user_id: number; hash: string }>(
    "select user_id, hash from password_logins where username = lower($1)",
    [username],
  );
  return (await matches(password, row?.hash)) ? row!.user_id : null;
}

/** Also signs the user out everywhere. False when `current` is wrong. */
export async function changePassword(userId: number, current: string, password: string): Promise<boolean> {
  const row = await one<{ hash: string }>("select hash from password_logins where user_id = $1", [userId]);
  if (!(await matches(current, row?.hash))) return false;
  const changed = await one(
    `with changed as (
       update password_logins set hash = $2 where user_id = $1 and hash = $3 returning user_id
     ), signed_out as (
       delete from sessions s using changed c where s.user_id = c.user_id
     )
     select user_id from changed`,
    [userId, await hashPassword(password), row!.hash],
  );
  return !!changed;
}

export async function usernameOf(userId: number): Promise<string | null> {
  const row = await one<{ username: string }>("select username from password_logins where user_id = $1", [userId]);
  return row?.username ?? null;
}
