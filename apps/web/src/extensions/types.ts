/*
This file is part of Appojournal, a fork of the Notesnook project.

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
import type { Note } from "@notesnook/core";
import type { MenuItem } from "@notesnook/ui";

/**
 * An optional part of the app, in its own folder. Extensions are built with the
 * app and are never downloaded by it: they can read the decrypted notes, and the
 * site's security policy refuses scripts from elsewhere.
 */
export type Extension = {
  id: string;
  /** False hides everything the extension adds. */
  enabled: () => boolean;
  /** Buttons in the bar at the top, and under "Altro" on a phone. */
  barActions?: {
    id: string;
    label: string;
    title: string;
    run: () => void | Promise<unknown>;
  }[];
  /** Items in the menu of a note, both in the tree and in the lists. */
  noteMenuItems?: (note: Note) => MenuItem[];
};
