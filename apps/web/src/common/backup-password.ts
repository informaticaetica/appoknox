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

import { db } from "./db";

/**
 * Turns a backup password into the string the backup key is made from.
 * Argon2id (64 MiB) first, so a stolen backup file is slow to guess at;
 * then the backup format adds its own random salt.
 */
export function strengthenBackupPassword(password: string) {
  return db.storage().hash(password, "appojournal-backup");
}
