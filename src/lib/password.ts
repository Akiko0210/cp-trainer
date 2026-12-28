import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { one } from "./db";

/* Email and password accounts. Local testing only: passwordSignInEnabled() in auth.ts. */

const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, COST, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
}

/** Returns the new user's id, or null when the email already has an account. */
export async function createPasswordUser(email: string, password: string): Promise<number | null> {
  const salt = randomBytes(16);
  const hash = `${salt.toString("base64url")}.${(await derive(password, salt)).toString("base64url")}`;
  try {
    const row = await one<{ user_id: number }>(
      `with created as (
         insert into users (display_name, email, last_seen_at) values ($1, $2, now()) returning id
       )
       insert into password_logins (user_id, email, hash)
       select id, $2, $3 from created returning user_id`,
      [email.split("@")[0], email, hash],
    );
    return row!.user_id;
  } catch (error) {
    // The whole statement rolls back, so no user is left behind.
    if ((error as { code?: string }).code === "23505") return null;
    throw error;
  }
}

export async function checkPassword(email: string, password: string): Promise<number | null> {
  const row = await one<{ user_id: number; hash: string }>(
    "select user_id, hash from password_logins where email = $1",
    [email],
  );
  // An unknown email does the same work, so timing doesn't say which emails exist.
  const [salt, key] = (row?.hash ?? "").split(".").map((part) => Buffer.from(part, "base64url"));
  const given = await derive(password, salt);
  return row && timingSafeEqual(given, key) ? row.user_id : null;
}
