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
import { ONLINE_JOURNALS_ENABLED } from "../../common/appo-version";
import { useStore as useOnlineSyncStore } from "../../stores/online-sync-store";
import type { Extension } from "../types";

// The dialog and its libraries load only when they are needed.
const open = async (noteId?: string) =>
  (await import("./dialog")).AiUpdateDialog.show({ noteId });

/** One assistant reads a note the owner shares, and proposes a new text. */
export const aiUpdate: Extension = {
  id: "ai-update",
  // It needs the account that the assistants are connected to.
  enabled: () => {
    const { username, owner, sessionExpired } = useOnlineSyncStore.getState();
    return ONLINE_JOURNALS_ENABLED && !!username && !owner && !sessionExpired;
  },
  barActions: [
    {
      id: "ai-update",
      label: "Modifiche IA",
      title: "Note condivise con le IA e modifiche da approvare",
      run: () => open()
    }
  ],
  noteMenuItems: (note) => [
    {
      type: "button",
      key: "ai-update-share",
      title: "Condividi con l’IA…",
      onClick: () => void open(note.id)
    }
  ]
};
