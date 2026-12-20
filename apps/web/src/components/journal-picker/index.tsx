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


import { useEffect, useState } from "react";
import { Box, Button, Flex, Input, Text } from "@theme-ui/components";
import {
  JournalEntry,
  createJournal,
  getActiveJournalId,
  listJournals
} from "../../common/journals";
import { useKeyStore } from "../../interfaces/key-store";
import { L } from "../../common/start-text";
import { CloudLock, LocalDisk } from "../icons";

const OPEN_ONCE_KEY = "appoOpenJournal";

/**
 * Set by the lock screen: the person just typed the passphrase, so show
 * the list of journals before opening one. Not set on first run or after
 * signing in on a new device, where the journal to open is already known.
 */
export const journalPickerState = { show: false };

/** switchJournal: open this journal right after the next unlock. */
export function openJournalAfterUnlock(id: string) {
  try {
    sessionStorage.setItem(OPEN_ONCE_KEY, id);
  } catch {
    // the list shows instead
  }
}

function takeOpenOnce() {
  try {
    const id = sessionStorage.getItem(OPEN_ONCE_KEY);
    sessionStorage.removeItem(OPEN_ONCE_KEY);
    return id;
  } catch {
    return null;
  }
}

/**
 * "Your journals": after unlocking, the person picks which journal (file)
 * to open, or makes a new one. Every journal on this device has its own
 * encrypted database; nothing of it is read until it is opened.
 */
export function JournalPicker(props: { onOpen: () => void }) {
  const { onOpen } = props;
  const [journals, setJournals] = useState<JournalEntry[]>();
  const [activeId, setActiveId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  useEffect(() => {
    (async () => {
      const once = takeOpenOnce();
      const list = await listJournals();
      if (once && list.some((j) => j.id === once)) {
        await useKeyStore.getState().setValue("activeJournal", once);
        return onOpen();
      }
      if (!journalPickerState.show) return onOpen();
      setActiveId(await getActiveJournalId());
      setJournals(list);
    })();
  }, []);

  const open = async (id: string) => {
    await useKeyStore.getState().setValue("activeJournal", id);
    journalPickerState.show = false;
    onOpen();
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    await open(await createJournal(name));
  };

  if (!journals) return null;

  return (
    <Flex
      id="journal-picker"
      sx={{
        height: "100%",
        overflowY: "auto",
        flexDirection: "column",
        alignItems: "center",
        bg: "background",
        py: 5,
        px: 3
      }}
    >
      <Text variant="heading" sx={{ fontSize: 24 }}>
        {L("Your journals", "I tuoi quaderni")}
      </Text>
      <Text variant="body" sx={{ color: "paragraph-secondary", mt: 1, mb: 3 }}>
        {L("Choose which one to open.", "Scegli quale aprire.")}
      </Text>
      <Flex
        sx={{ flexDirection: "column", gap: 2, width: "100%", maxWidth: 460 }}
      >
        {journals.map((j) => (
          <Button
            key={j.id}
            id={`journal-open-${j.id}`}
            variant="secondary"
            autoFocus={j.id === activeId}
            onClick={() => open(j.id)}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 3,
              textAlign: "left",
              p: 3,
              border: "2px solid",
              borderColor: j.id === activeId ? "accent" : "border",
              borderRadius: "dialog"
            }}
          >
            {j.online ? <CloudLock size={22} /> : <LocalDisk size={22} />}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Text
                variant="title"
                sx={{ display: "block", fontWeight: "bold" }}
              >
                {j.name}.appo
              </Text>
              <Text variant="subBody" sx={{ display: "block" }}>
                {j.online
                  ? j.online.owner
                    ? L(
                        `Shared by ${j.online.owner}`,
                        `Condiviso da ${j.online.owner}`
                      )
                    : L(
                        `Online · ${j.online.username}`,
                        `Online · ${j.online.username}`
                      )
                  : L("Only on this device", "Solo su questo dispositivo")}
                {j.id === activeId
                  ? L(" · opened last", " · aperto per ultimo")
                  : ""}
              </Text>
            </Box>
          </Button>
        ))}

        {creating ? (
          <Flex
            as="form"
            sx={{ gap: 2, mt: 2 }}
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Input
              id="journal-new-name"
              autoFocus
              placeholder={L("Name of the new journal", "Nome del nuovo quaderno")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <Button type="submit" variant="accent" disabled={!newName.trim()}>
              {L("Create", "Crea")}
            </Button>
          </Flex>
        ) : (
          <Button
            id="journal-new"
            variant="secondary"
            onClick={() => setCreating(true)}
            sx={{ mt: 2 }}
          >
            {L("+ New journal on this device", "+ Nuovo quaderno su questo dispositivo")}
          </Button>
        )}
        <Text variant="subBody" sx={{ mt: 2, textAlign: "center" }}>
          {L(
            "Online journals of your account that aren't on this device yet: open any journal, then use the name at the top.",
            "Quaderni online del tuo account non ancora su questo dispositivo: apri un quaderno e poi usa il nome in alto."
          )}
        </Text>
      </Flex>
    </Flex>
  );
}
