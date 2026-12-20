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
Texts of the start and unlock screens, in Italian when the browser is set
to Italian and in English otherwise. These screens show before the app's
own language files load, so they carry their own words.
*/

const italian =
  typeof navigator !== "undefined" &&
  (navigator.languages?.[0] || navigator.language || "")
    .toLowerCase()
    .startsWith("it");

/** Picks the English or the Italian text. */
export function L(en: string, it: string) {
  return italian ? it : en;
}
