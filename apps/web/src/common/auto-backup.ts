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
Encrypted backups, offered while the journal is open: every 2 hours, and
whenever the notes have grown by 5000 characters since the last backup (or
since the offer was put off). A backup is a .nnbackupz file encrypted with
a key made from the backup password, chosen once on the first backup and
kept, locked, in the key store. Restoring asks for that password.
*/

import { formatDate } from "@notesnook/core";
import { db } from "./db";
import { useKeyStore } from "../interfaces/key-store";
import { showToast } from "../utils/toast";
import { showPasswordDialog } from "../dialogs/password-dialog";
import { TaskManager } from "./task-manager";
import { createWritableStream } from "./desktop-bridge";
import { backupToZipFiles } from "./index";
import { strengthenBackupPassword } from "./backup-password";
import { L } from "./start-text";
import type { ZipFile } from "../utils/streams/zip-stream";

export const BACKUP_EVERY = 2 * 60 * 60 * 1000;
export const BACKUP_GROWTH = 5000;
const CHECK_EVERY = 60 * 1000;
const STATE_KEY = "appoBackupOffer";
const MIN_BACKUP_PASSWORD = 8;

type OfferState = { lastAt: number; chars: number };

let timer: ReturnType<typeof setInterval> | undefined;
let offerShown: { hide: () => void } | undefined;
let busy = false;

async function readState(): Promise<OfferState | undefined> {
  return (await db.config().getItem(STATE_KEY)) as OfferState | undefined;
}

/** Starts the clock again: after a backup, or when it is put off. */
async function resetState() {
  const state: OfferState = {
    lastAt: Date.now(),
    chars: await db.backup.contentLength()
  };
  await db.config().setItem(STATE_KEY, state);
  return state;
}

/** Whether a backup is due now, and why. */
export function backupDue(
  state: OfferState,
  now: number,
  chars: number
): "time" | "growth" | undefined {
  if (chars - state.chars >= BACKUP_GROWTH) return "growth";
  if (now - state.lastAt >= BACKUP_EVERY) return "time";
  return undefined;
}

async function check() {
  if (busy || offerShown) return;
  const state = (await readState()) || (await resetState());
  const reason = backupDue(
    state,
    Date.now(),
    await db.backup.contentLength()
  );
  if (reason) offerBackup(reason);
}

function offerBackup(reason: "time" | "growth") {
  const message =
    reason === "growth"
      ? L(
          "You've written a lot since your last backup. Save an encrypted backup?",
          "Hai scritto parecchio dall'ultimo backup. Vuoi salvare un backup cifrato?"
        )
      : L(
          "It's been 2 hours since your last backup. Save an encrypted backup?",
          "Sono passate 2 ore dall'ultimo backup. Vuoi salvare un backup cifrato?"
        );
  const toast = showToast(
    "info",
    message,
    [
      {
        text: L("Save backup", "Salva backup"),
        type: "accent",
        onClick: () => {
          toast.hide();
          offerShown = undefined;
          backupNow();
        }
      },
      {
        text: L("Later", "Più tardi"),
        type: "paragraph",
        onClick: () => {
          toast.hide();
          offerShown = undefined;
          resetState();
        }
      }
    ],
    0
  );
  offerShown = toast;
}

/** Offers backups while the journal is open (called once after unlock). */
export function startBackupOffers() {
  if (timer) return;
  timer = setInterval(() => {
    check().catch((e) => console.error("Backup offer", e));
  }, CHECK_EVERY);
  // A first look soon after opening (a backup may be overdue).
  setTimeout(() => check().catch(() => undefined), 10 * 1000);
}

/** The backup key; asks for a new backup password the first time. */
async function backupKey() {
  const store = useKeyStore.getState();
  const saved = await store.getValue("backupKey");
  if (saved && saved.key) return saved;
  return await chooseBackupPassword();
}

/** Asks for a (new) backup password and keeps the key made from it. */
export async function chooseBackupPassword() {
  let made: { key: string; salt: string } | undefined;
  const ok = await showPasswordDialog({
    title: L("Choose a backup password", "Scegli la password dei backup"),
    subtitle: L(
      "Your backups are encrypted with this password. You will need it to restore a backup, also on another device. You can use your account password. If you lose it, the backups can't be opened.",
      "I backup sono cifrati con questa password. Ti servirà per ripristinarli, anche su un altro dispositivo. Puoi usare la password del tuo account. Se la perdi, i backup non si possono aprire."
    ),
    inputs: {
      password: {
        label: L("Backup password", "Password dei backup"),
        autoComplete: "new-password"
      },
      confirm: {
        label: L("Repeat it", "Ripetila"),
        autoComplete: "new-password"
      }
    },
    validate: async ({ password, confirm }) => {
      if (password.length < MIN_BACKUP_PASSWORD)
        throw new Error(
          L(
            `Use at least ${MIN_BACKUP_PASSWORD} characters.`,
            `Usa almeno ${MIN_BACKUP_PASSWORD} caratteri.`
          )
        );
      if (password !== confirm)
        throw new Error(
          L("The passwords don't match.", "Le password non coincidono.")
        );
      const key = await db
        .storage()
        .generateCryptoKey(await strengthenBackupPassword(password));
      if (!key.key || !key.salt) throw new Error("Could not make the key.");
      made = { key: key.key, salt: key.salt };
      await useKeyStore.getState().setValue("backupKey", made);
      return true;
    }
  });
  return ok ? made : undefined;
}

/** Saves an encrypted backup now (a .nnbackupz download). */
export async function backupNow() {
  if (busy) return false;
  busy = true;
  try {
    const key = await backupKey();
    if (!key) return false;
    const stamp = formatDate(Date.now(), {
      type: "date-time",
      dateFormat: "YYYY-MM-DD",
      timeFormat: "24-hour"
    }).replace(/[^0-9-]+/g, "-");
    const filePath = `Appojournal-backup-${stamp}.nnbackupz`;
    const error = await TaskManager.startTask<Error | void>({
      type: "modal",
      title: L("Encrypted backup", "Backup cifrato"),
      subtitle: L("Saving your journal…", "Salvo il tuo diario…"),
      action: async (report) => {
        const { createZipStream } = await import(
          "../utils/streams/zip-stream"
        );
        const writeStream = await createWritableStream(filePath);
        const files = backupToZipFiles(
          { encrypt: true, mode: "partial", key },
          report
        );
        await new ReadableStream<ZipFile>(
          {
            async pull(controller) {
              const { value, done } = await files.next();
              if (done) controller.close();
              else controller.enqueue(value);
            },
            async cancel() {
              await files.return(undefined);
            }
          },
          { highWaterMark: 0 }
        )
          .pipeThrough(createZipStream())
          .pipeTo(writeStream);
      }
    }).catch((e) => e as Error);
    if (error) {
      showToast(
        "error",
        `${L("Backup failed", "Backup non riuscito")}: ${error.message}`
      );
      return false;
    }
    await resetState();
    showToast(
      "success",
      L(
        `Encrypted backup saved: ${filePath}. Keep it somewhere safe, away from this device.`,
        `Backup cifrato salvato: ${filePath}. Conservalo in un posto sicuro, lontano da questo dispositivo.`
      ),
      undefined,
      8000
    );
    return true;
  } finally {
    busy = false;
  }
}
