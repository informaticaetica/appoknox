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
Sign-in chosen on the start screen, before the journal exists on this
device. The online password also becomes the passphrase that locks this
device, so there is one password to remember. It is kept in memory only
until the app has opened and signed in (see start-sign-in.ts).
*/

export type StartSignIn =
  | { kind: "login"; email: string; password: string }
  /** The admin's first access: the account is made with a new password. */
  | {
      kind: "first";
      email: string;
      password: string;
      setupToken: string;
      /** The admin account exists (forgotten password): start it again. */
      exists?: boolean;
    }
  /** New account (code by email when the site verifies addresses). */
  | { kind: "signup"; email: string; password: string; code?: string }
  /** Forgotten password: the account starts again, empty (code by email). */
  | { kind: "reset"; email: string; password: string; code: string };

let pending: StartSignIn | undefined;

/** Hands the job over (once). */
export function takeStartSignIn() {
  const job = pending;
  pending = undefined;
  return job;
}

export function setStartSignIn(value: StartSignIn) {
  pending = value;
}

export function hasStartSignIn() {
  return !!pending;
}

export type FirstAccess = { setupToken: string; exists: boolean };

/**
 * Asks the server whether this is the admin with the temporary password:
 * first access, or (when the account exists) a forgotten password. Returns
 * the setup token, or undefined.
 */
export async function checkFirstAccess(email: string, password: string) {
  try {
    const res = await fetch("/api/auth/first-access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase(), password })
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      setupToken?: string;
      exists?: boolean;
    };
    if (!data.setupToken) return;
    return {
      setupToken: data.setupToken,
      exists: !!data.exists
    } as FirstAccess;
  } catch {
    return;
  }
}

/**
 * Sends a verification code to `email`. Returns false when the server
 * doesn't send codes (then a forgotten password can't be reset by email).
 */
export async function sendStartCode(email: string) {
  let res: Response;
  try {
    res = await fetch("/api/auth/email-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase() })
    });
  } catch {
    throw new Error("Could not reach the server. Check your connection.");
  }
  const data = (await res.json().catch(() => ({}))) as {
    required?: boolean;
    message?: string;
  };
  if (!res.ok) throw new Error(data.message || `Server error (${res.status})`);
  return !!data.required;
}
