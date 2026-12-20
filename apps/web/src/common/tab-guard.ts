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
One journal, several tabs. Tabs of the same version share the local
database (the first tab serves it to the others). A tab of an older
version can't talk to a newer one, so the newer tab would wait forever on
"Decrypting your notes". This file lets tabs tell each other apart:

- every tab says hello with its version when it starts;
- a tab hears a newer version (or a "use it here" request) and steps aside:
  it saves what is being typed and reloads into a quiet screen that holds
  nothing open, so the other tab gets the database;
- the quiet screen has a "Use it here" button to take the journal back.
*/

import { APPO_VERSION } from "./appo-version";
import { flushPendingSaves } from "../utils/pending-saves";

const CHANNEL_NAME = "appojournal-tabs";
const PASSIVE_KEY = "appoPassiveTab";

type TabMessage =
  | { type: "hello"; version: string }
  | { type: "takeover"; version: string };

let channel: BroadcastChannel | undefined;

function getChannel() {
  if (!channel && typeof BroadcastChannel !== "undefined")
    channel = new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

const versionNumber = (v: string) => Math.round(parseFloat(v) * 100) || 0;

/** True when this tab stepped aside for another one. */
export function isPassiveTab() {
  try {
    return sessionStorage.getItem(PASSIVE_KEY) === "1";
  } catch {
    return false;
  }
}

async function stepAside() {
  if (isPassiveTab()) return;
  await flushPendingSaves().catch(() => undefined);
  try {
    sessionStorage.setItem(PASSIVE_KEY, "1");
  } catch {
    // without sessionStorage the tab just reloads
  }
  location.reload();
}

/** Called once at start-up by an active tab. */
export function startTabGuard() {
  const c = getChannel();
  if (!c) return;
  c.onmessage = (e: MessageEvent<TabMessage>) => {
    const msg = e.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "takeover") void stepAside();
    else if (
      msg.type === "hello" &&
      versionNumber(msg.version) > versionNumber(APPO_VERSION)
    )
      void stepAside();
  };
  c.postMessage({ type: "hello", version: APPO_VERSION } as TabMessage);
}

/**
 * Asks every other tab to step aside, then reloads this one so it opens
 * the journal itself.
 */
export async function useJournalHere() {
  try {
    sessionStorage.removeItem(PASSIVE_KEY);
  } catch {
    // ignore
  }
  getChannel()?.postMessage({
    type: "takeover",
    version: APPO_VERSION
  } as TabMessage);
  // Give the other tabs a moment to save and let go of the database.
  await new Promise((r) => setTimeout(r, 1500));
  location.reload();
}
