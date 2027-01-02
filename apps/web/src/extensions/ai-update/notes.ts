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
import { isCipher } from "@notesnook/core";
import { db } from "../../common/db";
import { refreshStores } from "../../common/note-tree";
import { useEditorStore } from "../../stores/editor-store";
import { flushPendingSaves, pendingSaveActivity } from "../../utils/pending-saves";
import { canConvert, noteToMarkdown, noteVersion } from "./convert";

export type OpenNote = {
  id: string;
  title: string;
  html: string;
  markdown: string;
  version: string;
  readonly: boolean;
};

/** The note as it is now, including what was just typed in the editor. */
export async function readNote(id: string): Promise<OpenNote> {
  await flushPendingSaves();
  if (pendingSaveActivity().pending)
    throw Error("La nota si sta ancora salvando. Riprova tra un momento.");
  const note = await db.notes.note(id);
  if (!note) throw Error("La nota non è in questo quaderno, oppure è nel cestino.");
  const content = note.contentId ? await db.content.get(note.contentId) : undefined;
  if (content && (content.locked || isCipher(content.data)))
    throw Error("La nota è nella cassaforte. Le note protette non si condividono.");
  const html = (content?.data as string) || "<p></p>";
  const markdown = noteToMarkdown(html);
  return { id, title: note.title, html, markdown, readonly: !!note.readonly,
    version: await noteVersion(note.title, markdown) };
}

export async function readShareable(id: string) {
  const note = await readNote(id);
  if (!note.markdown) throw Error("La nota è vuota.");
  if (note.markdown.length > 100000) throw Error("La nota è troppo lunga per essere condivisa.");
  if (!canConvert(note.html))
    throw Error("Questa nota contiene elementi che la modifica con l’IA perderebbe, come immagini, allegati, tabelle, colori, caselle da spuntare o collegamenti ad altre note. Per ora si condividono solo note di testo.");
  return note;
}

/**
 * Puts the new text in the note. The text it replaces goes first in the note's
 * history, always: a note approved from a draft has no history of its own.
 */
export async function updateNote(before: OpenNote, html: string) {
  const time = Date.now();
  await db.noteHistory.add(String(time), { noteId: before.id, title: before.title,
    type: "tiptap", data: before.html, locked: false });
  await db.notes.add({ id: before.id, title: before.title, sessionId: String(time + 1),
    content: { type: "tiptap", data: html } });
  // Open editors still hold the old text and would save it again.
  const store = useEditorStore.getState();
  const tabs = store.getTabsForNote(before.id);
  const wasActive = tabs.some((tab) => tab.id === store.activeTabId);
  if (tabs.length) store.closeTabs(...tabs.map((tab) => tab.id));
  await refreshStores();
  if (wasActive) await useEditorStore.getState().openSession(before.id, { force: true });
}
