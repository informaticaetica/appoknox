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
import type { Extension } from "./types";
import { aiUpdate } from "./ai-update";

/** Every extension of the app. To add one see README.md in this folder. */
const extensions: Extension[] = [aiUpdate];

const active = () => extensions.filter((extension) => extension.enabled());

export const extensionBarActions = () =>
  active().flatMap((extension) => extension.barActions || []);

export const extensionNoteMenuItems = (note: Note) =>
  active().flatMap((extension) => extension.noteMenuItems?.(note) || []);
