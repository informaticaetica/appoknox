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

import { SettingsGroup } from "./types";
import { useStore as useOnlineSyncStore } from "../../stores/online-sync-store";
import { useStore as useAppStore } from "../../stores/app-store";
import { showOnlineSyncDialog } from "../online-sync-dialog";
import { showPasswordDialog } from "../password-dialog";
import { ConfirmDialog } from "../confirm";
import { db } from "../../common/db";
import { showToast } from "../../utils/toast";
import { getTimeAgo } from "@notesnook/common";
import { JournalSetupDialog } from "../journal-setup-dialog";
import { TwoFactorSetupDialog } from "../two-factor-setup-dialog";
import { L } from "../../common/start-text";
import {
  JOURNAL_EXTENSION,
  DEFAULT_JOURNAL_NAME
} from "../../stores/online-sync-store";

const onSyncState = (listener: (state: unknown, prev: unknown) => void) =>
  useOnlineSyncStore.subscribe((s) => s.username, listener);

async function manageTwoFactor() {
  // undefined: a session from before Better Auth; turning it on upgrades it.
  const enabled = await db.appoSync.twoFactorEnabled().catch(() => undefined);
  const passwordInput = {
    password: {
      label: L("Online password", "Password online"),
      autoComplete: "current-password"
    }
  };
  if (enabled) {
    const ok = await showPasswordDialog({
      title: L("Turn off two-step sign-in", "Disattiva la verifica in due passaggi"),
      subtitle: L(
        "Signing in will ask only for the password again.",
        "L'accesso chiederà di nuovo solo la password."
      ),
      inputs: passwordInput,
      validate: async ({ password }) => {
        await db.appoSync.disableTwoFactor(password).catch(() => {
          throw new Error(L("Wrong password.", "Password sbagliata."));
        });
        return true;
      }
    });
    if (ok)
      showToast("success", L("Two-step sign-in is off", "Verifica in due passaggi disattivata"));
    return;
  }
  let setup: { totpURI: string; backupCodes: string[] } | undefined;
  const ok = await showPasswordDialog({
    title: L("Turn on two-step sign-in", "Attiva la verifica in due passaggi"),
    subtitle: L(
      "Type your online password to start.",
      "Scrivi la tua password online per cominciare."
    ),
    inputs: passwordInput,
    validate: async ({ password }) => {
      setup = await db.appoSync
        .enableTwoFactor(password)
        .catch((e: { code?: string }) => {
          throw new Error(
            e?.code === "already_on"
              ? L(
                  "Two-step sign-in is already on for this account.",
                  "La verifica in due passaggi è già attiva per questo account."
                )
              : L("Wrong password.", "Password sbagliata.")
          );
        });
      return true;
    }
  });
  if (!ok || !setup) return;
  if (await TwoFactorSetupDialog.show(setup))
    showToast("success", L("Two-step sign-in is on", "Verifica in due passaggi attiva"));
}

const isSignedIn = () => !!useOnlineSyncStore.getState().username;

async function signIn(mode: "signup" | "login") {
  const result = await showOnlineSyncDialog(mode);
  if (result) await useOnlineSyncStore.getState().onSignedIn(result);
}

export const OnlineSyncSettings: SettingsGroup[] = [
  {
    key: "online-sync",
    section: "sync",
    header: "Storage and sync",
    onRender: () => useOnlineSyncStore.getState().refresh(),
    onStateChange: onSyncState,
    settings: [
      {
        key: "journal-name",
        title: "Journal name",
        keywords: ["rename", "file", "appo", "name"],
        onStateChange: (listener) =>
          useOnlineSyncStore.subscribe((s) => s.journalName, listener),
        description: () =>
          `Shown at the top of the app as ${
            useOnlineSyncStore.getState().journalName || DEFAULT_JOURNAL_NAME
          }${JOURNAL_EXTENSION}.`,
        components: [
          {
            type: "button",
            title: "Rename",
            variant: "secondary",
            action: () => JournalSetupDialog.show({ renameOnly: true })
          }
        ]
      },
      {
        key: "online-sync-mode",
        title: "Not online yet",
        keywords: ["sync", "online", "account", "local", "sign in", "login"],
        description: () =>
          useOnlineSyncStore.getState().available
            ? "Journals live online. This one is still only on this device: sign in or create an account to put it online, end-to-end encrypted."
            : "Your journal is only on this device. Online sync is not set up on this server.",
        onStateChange: (listener) =>
          useOnlineSyncStore.subscribe((s) => s.available, listener),
        isHidden: isSignedIn,
        components: () =>
          useOnlineSyncStore.getState().available
            ? [
                {
                  type: "button",
                  title: "Create account",
                  variant: "primary",
                  action: () => signIn("signup")
                },
                {
                  type: "button",
                  title: "Sign in",
                  variant: "secondary",
                  action: () => signIn("login")
                }
              ]
            : []
      },
      {
        key: "online-sync-account",
        title: "Online sync is on",
        keywords: ["sync now", "account"],
        isHidden: () => !isSignedIn(),
        onStateChange: (listener) =>
          useAppStore.subscribe((s) => s.lastSynced, listener),
        description: () => {
          const { lastSynced } = useAppStore.getState();
          return `Signed in as ${
            useOnlineSyncStore.getState().username
          }. Notes are encrypted on this device before upload. Last synced: ${
            lastSynced ? getTimeAgo(lastSynced) : "never"
          }.`;
        },
        components: [
          {
            type: "button",
            title: "Sync now",
            variant: "secondary",
            action: () => useAppStore.getState().sync({ type: "full" })
          }
        ]
      },
      {
        key: "online-sync-email",
        title: "Use your email",
        keywords: ["email", "account name", "username"],
        description:
          "Accounts are now email addresses: it is how other people find you to share a journal. Your password stays the same and your notes stay encrypted.",
        isHidden: () =>
          !isSignedIn() ||
          (useOnlineSyncStore.getState().username || "").includes("@"),
        components: [
          {
            type: "button",
            title: "Set email",
            variant: "primary",
            action: async () => {
              let pending: { email: string; password: string } | undefined;
              let ok = !!(await showPasswordDialog({
                title: "Use your email as account name",
                message:
                  "After this you sign in with your email address on every device.",
                inputs: {
                  email: {
                    label: "Email",
                    type: "email",
                    autoComplete: "email"
                  },
                  password: {
                    label: "Online password",
                    autoComplete: "current-password"
                  }
                },
                validate: async ({ email, password }) => {
                  if (await db.appoSync.sendEmailCode(email)) {
                    pending = { email, password };
                    return true;
                  }
                  await db.appoSync.changeEmail(password, email);
                  return true;
                }
              }));
              // The server verifies addresses: ask for the code it sent.
              if (ok && pending) {
                const { email, password } = pending;
                ok = !!(await showPasswordDialog({
                  title: "Enter the code",
                  message: `We sent a 6-digit code to ${email}. It expires in 15 minutes.`,
                  inputs: {
                    code: {
                      label: "Code from the email",
                      type: "text",
                      inputMode: "numeric",
                      autoComplete: "one-time-code"
                    }
                  },
                  validate: async ({ code }) => {
                    await db.appoSync.changeEmail(password, email, code);
                    return true;
                  }
                }));
              }
              if (ok) {
                await useOnlineSyncStore.getState().refresh();
                showToast("success", "Your account now uses your email");
              }
            }
          }
        ]
      },
      {
        key: "online-sync-admin",
        title: "Admin dashboard",
        keywords: ["admin", "accounts", "users"],
        description:
          "You are this site's admin. The control panel is at /hq (opens in a new tab): totals, every account (email, last use, journals, space), suspend, sign out or delete an account, open or close sign-ups. Nobody, admin included, can read the journals.",
        onStateChange: (listener) =>
          useOnlineSyncStore.subscribe((s) => s.isAdmin, listener),
        isHidden: () => !useOnlineSyncStore.getState().isAdmin,
        components: [
          {
            type: "button",
            title: "Open HQ",
            variant: "secondary",
            action: () => {
              window.open("/hq", "_blank", "noopener");
            }
          }
        ]
      },
      {
        key: "online-sync-security-code",
        title: "Your security code",
        keywords: ["share", "sharing", "code", "verify"],
        description:
          "When someone shares a journal with you, or you with them, compare this code with what they see for you. If it is the same, nobody is in between.",
        isHidden: () => !isSignedIn(),
        components: [
          {
            type: "button",
            title: "Show code",
            variant: "secondary",
            action: async () => {
              const code = await db.appoSync.mySecurityCode();
              await ConfirmDialog.show({
                title: "Your security code",
                message: code,
                positiveButtonText: "Done"
              });
            }
          }
        ]
      },
      {
        key: "online-sync-password",
        title: "Change password",
        description:
          "Your other devices will be signed out. Your recovery key stays the same.",
        isHidden: () => !isSignedIn(),
        components: [
          {
            type: "button",
            title: "Change password",
            variant: "secondary",
            action: async () => {
              const ok = await showPasswordDialog({
                title: "Change online password",
                inputs: {
                  oldPassword: {
                    label: "Current password",
                    autoComplete: "current-password"
                  },
                  newPassword: {
                    label: "New password",
                    autoComplete: "new-password"
                  },
                  confirmPassword: {
                    label: "Confirm new password",
                    autoComplete: "new-password"
                  }
                },
                validate: async ({
                  oldPassword,
                  newPassword,
                  confirmPassword
                }) => {
                  if (newPassword.length < 10)
                    throw new Error("Use at least 10 characters.");
                  if (newPassword !== confirmPassword)
                    throw new Error("The passwords do not match.");
                  await db.appoSync.changePassword(oldPassword, newPassword);
                  return true;
                }
              });
              if (ok) showToast("success", "Password changed");
            }
          }
        ]
      },
      {
        key: "online-sync-two-factor",
        title: L("Two-step sign-in", "Verifica in due passaggi"),
        keywords: ["2fa", "two factor", "authenticator", "totp", "otp"],
        description: L(
          "Besides the password, signing in asks for a code from an authenticator app on your phone. Backup codes work if you lose the phone.",
          "Oltre alla password, l'accesso chiede un codice da un'app di autenticazione sul telefono. I codici di riserva servono se perdi il telefono."
        ),
        isHidden: () =>
          !isSignedIn() ||
          !useOnlineSyncStore.getState().username?.includes("@"),
        components: [
          {
            type: "button",
            title: L("Turn on or off", "Attiva o disattiva"),
            variant: "secondary",
            action: manageTwoFactor
          }
        ]
      },
      {
        key: "online-sync-local",
        title: "Switch back to local only",
        description:
          "Stops syncing on this device and signs out. Your notes stay on this device, and the online copy stays on the server until you delete the account.",
        // Journals live online: only offered when the server has no sync.
        isHidden: () =>
          !isSignedIn() || useOnlineSyncStore.getState().available,
        components: [
          {
            type: "button",
            title: "Switch to local only",
            variant: "secondary",
            action: async () => {
              const ok = await ConfirmDialog.show({
                title: "Switch to local only?",
                message:
                  "This device stops syncing. You can sign in again later.",
                positiveButtonText: "Switch to local only",
                negativeButtonText: "Cancel"
              });
              if (ok) await useOnlineSyncStore.getState().signOut();
            }
          }
        ]
      },
      {
        key: "online-sync-delete",
        title: "Delete online account",
        description:
          "Deletes your account and every encrypted note stored on the server. Notes on this device are kept.",
        isHidden: () => !isSignedIn(),
        components: [
          {
            type: "button",
            title: "Delete account",
            variant: "error",
            action: async () => {
              const ok = await showPasswordDialog({
                title: "Delete online account",
                message:
                  "This cannot be undone. Other devices signed in to this account will stop syncing.",
                inputs: {
                  password: {
                    label: "Password",
                    autoComplete: "current-password"
                  }
                },
                validate: async ({ password }) => {
                  await db.appoSync.deleteAccount(password);
                  return true;
                }
              });
              if (ok) {
                await useOnlineSyncStore.getState().refresh();
                showToast("success", "Online account deleted");
              }
            }
          }
        ]
      }
    ]
  }
];
