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
"Forgot your passphrase?": erases every journal on this device so the app
starts again from the start screen. The erase runs at the next page load,
before the app opens any database, so no open connection can block it.
Online journals are not touched.
*/

const FLAG = "appoDeviceReset";

/** Asks for the erase and reloads the page to run it. */
export function requestDeviceReset() {
  localStorage.setItem(FLAG, "1");
  history.replaceState(null, "", location.pathname);
  location.reload();
}

/** Runs a requested erase. Call before the app starts. */
export async function runPendingDeviceReset() {
  if (localStorage.getItem(FLAG) !== "1") return;
  try {
    await eraseDevice();
  } finally {
    localStorage.clear();
    sessionStorage.clear();
  }
}

async function eraseDevice() {
  // Databases (keys first: without them the rest is unreadable anyway).
  try {
    const dbs = (await indexedDB.databases?.()) || [];
    const names = dbs.map((d) => d.name).filter((n): n is string => !!n);
    names.sort((a, b) => Number(b.includes("key")) - Number(a.includes("key")));
    for (const name of names) await deleteDatabase(name);
  } catch (e) {
    console.error("erase: IndexedDB", e);
  }
  // Journal files (SQLite in the origin private file system, attachments).
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (root) {
      const names: string[] = [];
      for await (const name of (
        root as unknown as { keys(): AsyncIterable<string> }
      ).keys())
        names.push(name);
      for (const name of names)
        await root.removeEntry(name, { recursive: true }).catch((e) => {
          console.error("erase: file", name, e);
        });
    }
  } catch (e) {
    console.error("erase: files", e);
  }
  // Cached attachments; the app's own offline files stay.
  try {
    for (const name of await caches.keys())
      if (!name.startsWith("workbox")) await caches.delete(name);
  } catch (e) {
    console.error("erase: caches", e);
  }
}

function deleteDatabase(name: string) {
  return new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    const done = () => resolve();
    request.onsuccess = done;
    request.onerror = done;
    // Another tab still has it open: it is deleted once that tab closes.
    request.onblocked = () => setTimeout(done, 3000);
  });
}
