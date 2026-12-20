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
Accounts on Better Auth (https://better-auth.com), step 1 of 4.

Better Auth runs at /api/auth/* next to the older sign-in endpoints and
keeps its own tables (user, session, account, verification, twoFactor,
rateLimit) in the same D1 database. Its sessions live in httpOnly,
SameSite=Strict cookies.

The end-to-end encryption does not change. The "password" Better Auth
sees is the auth key the app derives from the real password with Argon2id,
the same value the older endpoints get; the encryption key never leaves
the device. Because that value is a random 256-bit key, a fast hash is
enough to store it (a slow one would only burn the Worker's CPU time),
and it is the same SHA-256 the older code uses. So every existing account
is copied into Better Auth's tables as it is, with no password reset and
no sign-in needed first.

In this step the older tables are still the source of truth: accounts are
created, renamed, given new passwords and deleted there, and then copied
over (syncAuthAccounts). That is why only the Better Auth endpoints that
can't disagree with them are open (ALLOWED_PATHS): sign-in, sign-out,
sessions, two-factor and the admin's read-only views. Sign-up, password
reset links and e-mail verification move over in the next step, with the
app.
*/

import { betterAuth } from "better-auth";
import { admin, bearer, twoFactor } from "better-auth/plugins";
import { adminEmails } from "./admin";
import { D1Database, Env, User } from "./types";
import { HttpError, safeEqual, sha256 } from "./util";

/** The tables Better Auth needs, as its own migration tool makes them. */
export const AUTH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "role" text, "banned" integer, "banReason" text, "banExpires" date, "twoFactorEnabled" integer)`,
  `CREATE TABLE IF NOT EXISTS "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade, "impersonatedBy" text)`,
  `CREATE TABLE IF NOT EXISTS "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null)`,
  `CREATE TABLE IF NOT EXISTS "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null)`,
  `CREATE TABLE IF NOT EXISTS "twoFactor" ("id" text not null primary key, "secret" text not null, "backupCodes" text not null, "userId" text not null references "user" ("id") on delete cascade, "verified" integer, "failedVerificationCount" integer, "lockedUntil" date)`,
  `CREATE TABLE IF NOT EXISTS "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null)`,
  `CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId")`,
  `CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId")`,
  `CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier")`,
  `CREATE INDEX IF NOT EXISTS "twoFactor_secret_idx" ON "twoFactor" ("secret")`,
  `CREATE INDEX IF NOT EXISTS "twoFactor_userId_idx" ON "twoFactor" ("userId")`
];

/** The Better Auth endpoints open in this step (under /api/auth). */
export const ALLOWED_PATHS = new Set([
  "/ok",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/verify-totp",
  "/two-factor/generate-backup-codes",
  "/two-factor/verify-backup-code",
  "/admin/list-users",
  "/admin/get-user",
  "/admin/has-permission",
  "/admin/list-user-sessions",
  "/admin/revoke-user-session",
  "/admin/revoke-user-sessions"
]);

// Stored password: "sha256$<salt>$<SHA-256(salt:authKey)>". The older
// tables keep exactly these two parts (server_salt, verifier).
const HASH_PREFIX = "sha256$";

function randomSalt() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export async function hashPassword(password: string) {
  const salt = randomSalt();
  return `${HASH_PREFIX}${salt}$${await sha256(salt, ":", password)}`;
}

export async function verifyPassword(data: { hash: string; password: string }) {
  if (!data.hash.startsWith(HASH_PREFIX)) return false;
  const [salt, digest] = data.hash.slice(HASH_PREFIX.length).split("$");
  if (!salt || !digest) return false;
  return safeEqual(await sha256(salt, ":", data.password), digest);
}

function createAuth(db: D1Database, env: Env, secret: string, origin: string) {
  // Sign-in attempts per IP per 15 minutes (default 10).
  const signInLimit = Number(env.SIGNIN_PER_15MIN) || 10;
  return betterAuth({
    appName: "Appojournal",
    baseURL: origin,
    basePath: "/api/auth",
    trustedOrigins: [origin],
    secret,
    // Better Auth talks to D1 directly (its built-in Kysely D1 dialect).
    database: db as never,
    // No usage data is sent anywhere.
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      // Accounts are still created by the older endpoint in this step.
      disableSignUp: true,
      // The "password" is a base64 auth key (44 characters).
      minPasswordLength: 40,
      maxPasswordLength: 100,
      password: { hash: hashPassword, verify: verifyPassword },
      revokeSessionsOnPasswordReset: true
    },
    session: {
      expiresIn: 30 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 15 * 60, max: signInLimit },
        "/two-factor/*": { window: 15 * 60, max: signInLimit }
      }
    },
    advanced: {
      useSecureCookies: origin.startsWith("https:"),
      cookiePrefix: "appo",
      defaultCookieAttributes: { sameSite: "strict", httpOnly: true },
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] }
    },
    plugins: [
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      twoFactor({ issuer: "Appojournal" }),
      // The app keeps one session per journal, so it sends the session as
      // "Authorization: Bearer" (from the set-auth-token header) instead of
      // relying on the browser's single cookie.
      bearer({ requireSignature: true })
    ]
  });
}

type Auth = ReturnType<typeof createAuth>;
const instances = new Map<string, Auth>();
let current: { db: D1Database; env: Env; secret: string } | undefined;

/** Remembers the bindings for this request (they don't change per deploy). */
export function useAuthEnv(db: D1Database, env: Env, secret: string) {
  if (current?.db !== db || current.secret !== secret) instances.clear();
  current = { db, env, secret };
}

function authFor(request: Request) {
  if (!current) throw new Error("useAuthEnv was not called");
  const origin = new URL(request.url).origin;
  let auth = instances.get(origin);
  if (!auth) {
    auth = createAuth(current.db, current.env, current.secret, origin);
    instances.set(origin, auth);
  }
  return auth;
}

/** Hands a request under /api/auth/ to Better Auth, if that path is open. */
export async function handleAuth(request: Request, path: string) {
  const sub = path.slice("/api/auth".length);
  if (!ALLOWED_PATHS.has(sub)) throw new HttpError(404, "not_found");
  return authFor(request).handler(request);
}

/** Ends one Better Auth session, by its id (sign-out with a bearer token). */
export function endAuthSession(db: D1Database, sessionId: string) {
  return db.prepare(`DELETE FROM session WHERE id = ?`).bind(sessionId);
}

/** Whether the request carries a Better Auth session cookie. */
export function hasAuthCookie(request: Request) {
  return /(^|;\s*)(__Secure-)?appo\.session_token=/.test(
    request.headers.get("Cookie") || ""
  );
}

/**
 * The account (in the older users table) behind a Better Auth session
 * cookie, or undefined when there is no valid session.
 */
export async function sessionUser(db: D1Database, request: Request) {
  const session = await authFor(request).api.getSession({
    headers: request.headers
  });
  if (!session) return undefined;
  const user = await db
    .prepare(`SELECT * FROM users WHERE username = ?`)
    .bind(session.user.email.toLowerCase())
    .first<User>();
  if (!user) return undefined;
  // The session token stands in for the older token hash (used by
  // "sign out everywhere else"; it never matches an older token).
  return { ...user, token_hash: "ba:" + session.session.id };
}

/**
 * Copies every account with an e-mail address from the older users table
 * into Better Auth's tables: new and changed ones are written, deleted ones
 * removed. Suspended accounts are banned and lose their sessions. Accounts
 * still named by a plain username are left out until they switch to their
 * e-mail (Better Auth signs in by e-mail).
 */
export async function syncAuthAccounts(db: D1Database, env: Env) {
  const admins = JSON.stringify(adminEmails(env));
  const t = new Date().toISOString();
  const accounts = `SELECT * FROM users WHERE instr(username, '@') > 0`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt,
           role, banned, twoFactorEnabled)
         SELECT 'u' || id, username, username, 1,
           strftime('%Y-%m-%dT%H:%M:%fZ', created_at / 1000.0, 'unixepoch'), ?1,
           CASE WHEN username IN (SELECT value FROM json_each(?2))
             THEN 'admin' ELSE 'user' END,
           suspended, 0
         FROM (${accounts}) WHERE true
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, email = excluded.email, role = excluded.role,
           banned = excluded.banned,
           updatedAt = CASE WHEN "user".email != excluded.email
             OR "user".role IS NOT excluded.role
             OR "user".banned IS NOT excluded.banned
             THEN excluded.updatedAt ELSE "user".updatedAt END`
      )
      .bind(t, admins),
    db
      .prepare(
        `INSERT INTO account (id, accountId, providerId, userId, password,
           createdAt, updatedAt)
         SELECT 'a' || id, 'u' || id, 'credential', 'u' || id,
           'sha256$' || server_salt || '$' || verifier, ?1, ?1
         FROM (${accounts}) WHERE true
         ON CONFLICT (id) DO UPDATE SET
           password = excluded.password,
           updatedAt = CASE WHEN account.password != excluded.password
             THEN excluded.updatedAt ELSE account.updatedAt END`
      )
      .bind(t),
    // Accounts deleted (or no longer an e-mail) in the older table.
    ...["session", "account", "twoFactor"].map((table) =>
      db.prepare(
        `DELETE FROM "${table}" WHERE "userId" NOT IN
           (SELECT 'u' || id FROM (${accounts}))`
      )
    ),
    db.prepare(
      `DELETE FROM "user" WHERE id NOT IN (SELECT 'u' || id FROM (${accounts}))`
    ),
    // Suspended accounts can't keep a session.
    db.prepare(
      `DELETE FROM session WHERE "userId" IN (SELECT id FROM "user" WHERE banned = 1)`
    )
  ]);
}

/**
 * Ends an account's Better Auth sessions (by the older user id), except
 * the one making the request when keep is its token_hash ("ba:<id>").
 */
export function endAuthSessions(db: D1Database, userId: number, keep = "") {
  return db
    .prepare(`DELETE FROM session WHERE "userId" = ? AND id != ?`)
    .bind("u" + userId, keep.startsWith("ba:") ? keep.slice(3) : "");
}

let firstSync: Promise<void> | undefined;

/** Copies the accounts once per Worker start (later writes copy again). */
export function ensureAuthAccounts(db: D1Database, env: Env) {
  if (!firstSync)
    firstSync = syncAuthAccounts(db, env).catch((e) => {
      firstSync = undefined;
      throw e;
    });
  return firstSync;
}

/** Whether the account turned on two-step sign-in (older id). */
export async function hasTwoFactor(db: D1Database, userId: number) {
  const row = await db
    .prepare(`SELECT "twoFactorEnabled" AS on2fa FROM "user" WHERE id = ?`)
    .bind("u" + userId)
    .first<{ on2fa: number | null }>();
  return !!row?.on2fa;
}
