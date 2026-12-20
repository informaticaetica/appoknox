/*
This file is part of Appojournal, a fork of the Notesnook project
(https://notesnook.com/).

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

/*
The site's administrator. ADMIN_EMAIL names the admin account (one or more
addresses, comma-separated). The admin's dashboard shows totals and the
accounts (e-mail, creation date, last use, journals, space used), and can
suspend, sign out or delete an account and open or close sign-ups. Like
everyone else, the admin cannot read any journal: they are encrypted with
keys that never reach the server.

First access: the admin account is not created in advance (its keys must be
made on the admin's device). The site owner sets ADMIN_TEMP_PASSWORD as a
secret. Signing in with the admin e-mail and that temporary password, before
the account exists, returns a short-lived setup token; the app then makes
the person choose a new password at once and creates the account with it.
The temporary password never becomes the account's password, and stops
working once the account exists.
*/

import {
  authenticate,
  ipKey,
  quota,
  registrationOpen,
  removeUser
} from "./auth";
import { endAuthSessions, syncAuthAccounts } from "./better-auth";
import { D1Database, Env } from "./types";
import { HttpError, hmac, json, normalizeEmail, readJson } from "./util";

const SETUP_TTL = 30 * 60 * 1000;

export function adminEmails(env: Env) {
  return (env.ADMIN_EMAIL || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdmin(env: Env, username: string) {
  return adminEmails(env).includes(username.toLowerCase());
}

async function sameText(secret: string, a: string, b: string) {
  // Compares HMACs, so the time taken says nothing about the password.
  return (await hmac(secret, "cmp:" + a)) === (await hmac(secret, "cmp:" + b));
}

const setupToken = (secret: string, email: string, expires: number) =>
  hmac(secret, `admin-setup:${email}:${expires}`);

// POST /api/auth/first-access { email, password } -> { setupToken }
export async function firstAccess(
  db: D1Database,
  secret: string,
  env: Env,
  request: Request
) {
  const body = await readJson(request, 4 * 1024);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  const ip = await ipKey(request, secret);
  const fails = await db
    .prepare(`SELECT COUNT(*) AS n FROM attempts WHERE key = ? AND at > ?`)
    .bind("first:" + ip, Date.now() - 60 * 60 * 1000)
    .first<{ n: number }>();
  if ((fails?.n || 0) >= 10) throw new HttpError(429, "too_many_attempts");

  // Pasted into a text box, the secret can pick up spaces or a new line.
  const temp = (env.ADMIN_TEMP_PASSWORD || "").trim();
  const exists = await db
    .prepare(`SELECT id FROM users WHERE username = ?`)
    .bind(email)
    .first();
  if (
    !temp ||
    !isAdmin(env, email) ||
    !(await sameText(secret, password.trim(), temp))
  ) {
    await db
      .prepare(`INSERT INTO attempts (key, at) VALUES (?, ?)`)
      .bind("first:" + ip, Date.now())
      .run();
    throw new HttpError(404, "no_first_access");
  }
  const expires = Date.now() + SETUP_TTL;
  // If the admin account exists already (forgotten password), the token
  // lets the admin start it again, empty, with a new password (auth/reset).
  return json({
    setupToken: `${expires}.${await setupToken(secret, email, expires)}`,
    exists: !!exists
  });
}

/** Throws unless `token` came from firstAccess for this e-mail. */
export async function checkSetupToken(
  secret: string,
  env: Env,
  email: string,
  token: unknown
) {
  const [expires, mac] = typeof token === "string" ? token.split(".", 2) : [];
  const t = Number(expires);
  if (
    !isAdmin(env, email) ||
    !mac ||
    !(t > Date.now()) ||
    mac !== (await setupToken(secret, email, t))
  )
    throw new HttpError(403, "bad_setup_token");
}

async function requireAdmin(db: D1Database, env: Env, request: Request) {
  const user = await authenticate(db, request);
  if (!isAdmin(env, user.username)) throw new HttpError(403, "not_admin");
  return user;
}

// GET /api/admin/users -> { users: [...] } (never any journal content)
export async function listUsers(db: D1Database, env: Env, request: Request) {
  await requireAdmin(db, env, request);
  const { results } = await db
    .prepare(
      `SELECT u.username AS email, u.created_at AS createdAt, u.bytes AS bytes,
        u.last_seen AS lastSeen, u.suspended AS suspended,
        (SELECT COUNT(*) FROM spaces s WHERE s.user_id = u.id) AS journals,
        (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id AND i.data IS NOT NULL) AS items,
        (SELECT COUNT(*) FROM shares h WHERE h.owner_id = u.id) AS shares,
        (SELECT COUNT(*) FROM shares h WHERE h.member_id = u.id AND h.status = 'accepted') AS sharedWithMe,
        (SELECT COUNT(*) FROM sessions x WHERE x.user_id = u.id AND x.expires_at > ?) AS sessions
       FROM users u ORDER BY u.created_at DESC LIMIT 2000`
    )
    .bind(Date.now())
    .all<{
      email: string;
      createdAt: number;
      bytes: number;
      lastSeen: number | null;
      suspended: number;
      journals: number;
      items: number;
      shares: number;
      sharedWithMe: number;
      sessions: number;
    }>();
  return json({
    users: results.map((u) => ({
      ...u,
      suspended: !!u.suspended,
      isAdmin: isAdmin(env, u.email)
    }))
  });
}

// GET /api/admin/stats -> totals for the dashboard
export async function stats(db: D1Database, env: Env, request: Request) {
  await requireAdmin(db, env, request);
  const week = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const row = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM users) AS accounts,
        (SELECT COUNT(*) FROM users WHERE created_at > ?) AS newThisWeek,
        (SELECT COUNT(*) FROM users WHERE last_seen > ?) AS activeThisWeek,
        (SELECT COUNT(*) FROM users WHERE suspended = 1) AS suspended,
        (SELECT COALESCE(SUM(MAX(n, 1)), 0) FROM (SELECT (SELECT COUNT(*) FROM spaces s WHERE s.user_id = u.id) AS n FROM users u)) AS journals,
        (SELECT COALESCE(SUM(bytes), 0) FROM users) AS bytes,
        (SELECT COUNT(*) FROM shares WHERE status = 'accepted') AS shares`
    )
    .bind(week, week)
    .first<Record<string, number>>();
  return json({
    ...row,
    quota: quota(env),
    registrationOpen: await registrationOpen(db, env),
    registrationLockedByEnv: env.REGISTRATION_OPEN === "false"
  });
}

async function findUser(db: D1Database, email: string) {
  const row = await db
    .prepare(`SELECT id, username FROM users WHERE username = ?`)
    .bind(normalizeEmail(email))
    .first<{ id: number; username: string }>();
  if (!row) throw new HttpError(404, "no_such_user");
  return row;
}

// POST /api/admin/users/suspend { email, suspended } -> blocks or unblocks
// sign-in and sync; suspending also signs the account out everywhere.
export async function suspendUser(db: D1Database, env: Env, request: Request) {
  const admin = await requireAdmin(db, env, request);
  const body = await readJson(request, 4 * 1024);
  const user = await findUser(db, String(body.email || ""));
  if (user.id === admin.id) throw new HttpError(400, "cannot_suspend_self");
  const suspended = body.suspended === true;
  await db.batch([
    db
      .prepare(`UPDATE users SET suspended = ? WHERE id = ?`)
      .bind(suspended ? 1 : 0, user.id),
    ...(suspended
      ? [db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(user.id)]
      : [])
  ]);
  // Copies the ban to Better Auth, which also ends its sessions.
  await syncAuthAccounts(db, env);
  return json({ ok: true, suspended });
}

// POST /api/admin/users/signout { email } -> ends all its sessions
export async function signOutUser(db: D1Database, env: Env, request: Request) {
  const admin = await requireAdmin(db, env, request);
  const body = await readJson(request, 4 * 1024);
  const user = await findUser(db, String(body.email || ""));
  // The admin's own current session stays.
  const keep = user.id === admin.id ? admin.token_hash : "";
  await db.batch([
    db
      .prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`)
      .bind(user.id, keep),
    endAuthSessions(db, user.id, keep)
  ]);
  return json({ ok: true });
}

// PUT /api/admin/registration { open } -> opens or closes new sign-ups
export async function setRegistration(
  db: D1Database,
  env: Env,
  request: Request
) {
  await requireAdmin(db, env, request);
  const body = await readJson(request, 1024);
  await db
    .prepare(
      `INSERT OR REPLACE INTO meta (key, value) VALUES ('registration', ?)`
    )
    .bind(body.open === false ? "closed" : "open")
    .run();
  return json({ ok: true, registrationOpen: await registrationOpen(db, env) });
}

// DELETE /api/admin/users?email= -> deletes that account and its data
export async function deleteUser(
  db: D1Database,
  env: Env,
  request: Request,
  url: URL
) {
  const admin = await requireAdmin(db, env, request);
  const email = normalizeEmail(url.searchParams.get("email") || "");
  if (email === admin.username) throw new HttpError(400, "cannot_delete_self");
  const row = await db
    .prepare(`SELECT id FROM users WHERE username = ?`)
    .bind(email)
    .first<{ id: number }>();
  if (!row) throw new HttpError(404, "no_such_user");
  await removeUser(db, env, row.id);
  return json({ ok: true });
}
