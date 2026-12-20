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
Two-step sign-in (an authenticator app such as Google Authenticator,
Aegis or 2FAS). The server side is Better Auth's twoFactor plugin; this
file asks for the code while signing in.
*/

import { db } from "./db";
import { showPasswordDialog } from "../dialogs/password-dialog";
import { L } from "./start-text";

/** Asks for the 6-digit code (or a backup code). Undefined = cancelled. */
export async function askTwoFactorCode(retry: boolean) {
  let code: string | undefined;
  const ok = await showPasswordDialog({
    title: L("Verification code", "Codice di verifica"),
    subtitle: retry
      ? L(
          "That code did not work. Try the newest one.",
          "Il codice non era giusto. Prova quello più recente."
        )
      : L(
          "Open your authenticator app and type the 6-digit code for Appojournal. If you lost the phone, type one of your backup codes.",
          "Apri l'app di autenticazione e scrivi il codice di 6 cifre di Appojournal. Se hai perso il telefono, scrivi uno dei codici di riserva."
        ),
    inputs: {
      code: {
        label: L("Code", "Codice"),
        type: "text",
        inputMode: "numeric",
        autoComplete: "one-time-code",
        placeholder: "123456"
      }
    },
    validate: async ({ code: value }) => {
      code = value.replace(/\s+/g, "");
      return code.length > 0;
    }
  });
  return ok ? code : undefined;
}

