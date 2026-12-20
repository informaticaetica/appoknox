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
The HQ page talks to the same /api as the app. It never opens a journal:
it only signs the administrator in and calls the admin endpoints. Keys are
derived exactly like in the app (Argon2id + HKDF), so the same e-mail and
password work in both places.
*/

import { NNCrypto } from "../interfaces/nncrypto";
import {
  createKeyBundle,
  deriveAccountKeys,
  deriveRecoveryKeys,
  generateDataKey,
  generateRecoveryKey,
  randomBytes,
  toBase64
} from "../../../../packages/core/src/api/appo-sync/keys";
import type { AdminStats, AdminUser } from "@notesnook/core";

export type { AdminStats, AdminUser };

/** Same salt prefix as the app's storage.hash (interfaces/storage.ts). */
const APP_SALT = "oVzKtazBo7d8sb7TBvY9jw";

// Only what the key helpers use.
const storage = {
  hash: (password: string, salt: string) =>
    NNCrypto.hash(password, `${APP_SALT}${salt}`),
  encrypt: (key: { key?: string; salt?: string }, text: string) =>
    NNCrypto.encrypt(key as never, text, "text", "base64")
} as never;

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
  }
}

const TOKEN = "hqToken";
let token = sessionStorage.getItem(TOKEN) || "";

export function hasSession() {
  return !!token;
}

function setToken(value: string) {
  token = value;
  if (value) sessionStorage.setItem(TOKEN, value);
  else sessionStorage.removeItem(TOKEN);
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

async function call<T>(method: string, path: string, body?: unknown) {
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "omit"
    });
  } catch {
    throw new ApiError(
      "Server non raggiungibile. Controlla la connessione.",
      "offline",
      0
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) setToken("");
    throw new ApiError(
      data?.message || `Errore del server (${res.status})`,
      data?.error || "error",
      res.status
    );
  }
  return data as T;
}

export type Health = {
  sync: boolean;
  alerts: boolean;
  verifyEmail: boolean;
  admin: boolean;
};

export const health = () => call<Health>("GET", "/health");

async function accountKeys(email: string, password: string) {
  const { salt } = await call<{ salt: string }>(
    "GET",
    `/auth/params?username=${encodeURIComponent(email)}`
  );
  return deriveAccountKeys(storage, email, password, salt);
}

/** Signs in. Throws if the account isn't an administrator. */
export async function login(email: string, password: string) {
  email = normalizeEmail(email);
  const keys = await accountKeys(email, password);
  const { token: t } = await call<{ token: string }>("POST", "/auth/login", {
    username: email,
    authKey: keys.authKey
  });
  setToken(t);
  await requireAdmin();
}

export async function requireAdmin() {
  const me = await call<{ username: string; isAdmin?: boolean }>(
    "GET",
    "/account"
  );
  if (!me.isAdmin) {
    await logout();
    throw new ApiError(
      "Questo account non è un amministratore.",
      "not_admin",
      403
    );
  }
  return me.username;
}

export async function logout() {
  if (token) await call("POST", "/auth/logout").catch(() => undefined);
  setToken("");
}

/**
 * The temporary password set on the server (ADMIN_TEMP_PASSWORD). Returns
 * a setup token, and whether the admin account exists already.
 */
export async function checkTemporaryPassword(email: string, password: string) {
  try {
    return await call<{ setupToken: string; exists: boolean }>(
      "POST",
      "/auth/first-access",
      { email: normalizeEmail(email), password }
    );
  } catch {
    return undefined;
  }
}

/**
 * With the setup token: creates the admin account, or (if it exists) starts
 * it again, empty, with `password`. Returns the new recovery key.
 */
export async function setAdminPassword(
  email: string,
  password: string,
  access: { setupToken: string; exists: boolean }
) {
  email = normalizeEmail(email);
  const salt = toBase64(randomBytes(16));
  const keys = await deriveAccountKeys(storage, email, password, salt);
  const recoveryKey = generateRecoveryKey();
  const recovery = await deriveRecoveryKeys(recoveryKey);
  const keyBundle = await createKeyBundle(
    storage,
    generateDataKey(),
    keys.encKey,
    recovery.encKey
  );
  const { token: t } = await call<{ token: string }>(
    "POST",
    access.exists ? "/auth/reset" : "/auth/register",
    {
      username: email,
      salt,
      authKey: keys.authKey,
      recoveryAuthKey: recovery.authKey,
      keyBundle,
      setupToken: access.setupToken
    }
  );
  setToken(t);
  return recoveryKey;
}

export const listUsers = async () =>
  (await call<{ users: AdminUser[] }>("GET", "/admin/users")).users;
export const stats = () => call<AdminStats>("GET", "/admin/stats");
export const suspendUser = (email: string, suspended: boolean) =>
  call("POST", "/admin/users/suspend", { email, suspended });
export const signOutUser = (email: string) =>
  call("POST", "/admin/users/signout", { email });
export const setRegistration = (open: boolean) =>
  call("PUT", "/admin/registration", { open });
export const deleteUser = (email: string) =>
  call("DELETE", `/admin/users?email=${encodeURIComponent(email)}`);
