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

import { useCallback, useEffect, useMemo, useState } from "react";
import { Box, Button, Flex, Input, Text } from "@theme-ui/components";
import Dialog from "../components/dialog";
import { BaseDialogProps, DialogManager } from "../common/dialog-manager";
import { Account, Loading, Trash } from "../components/icons";
import type { AdminStats, AdminUser } from "@notesnook/core";
import { getTimeAgo } from "@notesnook/common";
import { db } from "../common/db";
import { ConfirmDialog } from "./confirm";
import { showToast } from "../utils/toast";

type Sort = "recent" | "active" | "space" | "email";
type Filter = "all" | "active" | "inactive" | "suspended";

const DAY = 24 * 60 * 60 * 1000;

/**
 * The admin's dashboard. It shows only what the server knows: who has an
 * account, when they joined and last used it, how many journals and how much
 * space. Journals are encrypted on each device, so they can't be read here.
 */
export const AdminAccountsDialog = DialogManager.register(
  function AdminAccountsDialog(props: BaseDialogProps<boolean>) {
    const { onClose } = props;
    const [users, setUsers] = useState<AdminUser[]>();
    const [stats, setStats] = useState<AdminStats>();
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState<string>();
    const [query, setQuery] = useState("");
    const [sort, setSort] = useState<Sort>("recent");
    const [filter, setFilter] = useState<Filter>("all");

    const load = useCallback(async () => {
      try {
        const [u, s] = await Promise.all([
          db.appoSync.adminListUsers(),
          db.appoSync.adminStats()
        ]);
        setUsers(u);
        setStats(s);
        setError(undefined);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }, []);

    useEffect(() => {
      load();
    }, [load]);

    const shown = useMemo(() => {
      const q = query.trim().toLowerCase();
      const now = Date.now();
      return (users || [])
        .filter((u) => !q || u.email.includes(q))
        .filter((u) =>
          filter === "suspended"
            ? u.suspended
            : filter === "active"
            ? !!u.lastSeen && now - u.lastSeen < 7 * DAY
            : filter === "inactive"
            ? !u.lastSeen || now - u.lastSeen >= 30 * DAY
            : true
        )
        .sort((a, b) =>
          sort === "email"
            ? a.email.localeCompare(b.email)
            : sort === "space"
            ? b.bytes - a.bytes
            : sort === "active"
            ? (b.lastSeen || 0) - (a.lastSeen || 0)
            : b.createdAt - a.createdAt
        );
    }, [users, query, sort, filter]);

    const run = async (
      key: string,
      action: () => Promise<void>,
      done: string
    ) => {
      setBusy(key);
      try {
        await action();
        showToast("success", done);
        await load();
      } catch (e) {
        showToast("error", e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(undefined);
      }
    };

    const suspend = async (u: AdminUser) => {
      if (!u.suspended) {
        const ok = await ConfirmDialog.show({
          title: `Suspend ${u.email}?`,
          message:
            "They are signed out on every device and can't sign in or sync until you reactivate the account. Nothing is deleted.",
          positiveButtonText: "Suspend",
          negativeButtonText: "Cancel"
        });
        if (!ok) return;
      }
      await run(
        u.email,
        () => db.appoSync.adminSuspendUser(u.email, !u.suspended),
        u.suspended ? `${u.email} reactivated` : `${u.email} suspended`
      );
    };

    const signOut = async (u: AdminUser) => {
      const ok = await ConfirmDialog.show({
        title: `Sign out ${u.email} everywhere?`,
        message:
          "Every device signed in to this account must sign in again. Their notes stay on their devices and online.",
        positiveButtonText: "Sign out",
        negativeButtonText: "Cancel"
      });
      if (!ok) return;
      await run(
        u.email,
        () => db.appoSync.adminSignOutUser(u.email),
        `${u.email} signed out`
      );
    };

    const remove = async (u: AdminUser) => {
      const ok = await ConfirmDialog.show({
        title: `Delete the account ${u.email}?`,
        message:
          "The account and everything it stored on the server are deleted, including journals it shares with others. Copies on that person's devices stay there. This cannot be undone.",
        positiveButtonText: "Delete account",
        negativeButtonText: "Cancel"
      });
      if (!ok) return;
      await run(
        u.email,
        () => db.appoSync.adminDeleteUser(u.email),
        `${u.email} deleted`
      );
    };

    const toggleRegistration = async () => {
      if (!stats) return;
      await run(
        "registration",
        () => db.appoSync.adminSetRegistration(!stats.registrationOpen),
        stats.registrationOpen ? "New sign-ups closed" : "New sign-ups open"
      );
    };

    return (
      <Dialog
        testId="admin-dashboard"
        isOpen={true}
        title="Admin dashboard"
        description="Accounts on this site. You see only what the server sees: journals stay encrypted and unreadable, for you too."
        onClose={() => onClose(false)}
        negativeButton={{ text: "Close", onClick: () => onClose(false) }}
        width={960}
      >
        {error ? (
          <Text variant="error">{error}</Text>
        ) : !users || !stats ? (
          <Loading size={16} />
        ) : (
          <Flex sx={{ flexDirection: "column", gap: 3 }}>
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: [
                  "repeat(2, 1fr)",
                  "repeat(3, 1fr)",
                  "repeat(6, 1fr)"
                ],
                gap: 2
              }}
            >
              <Stat label="Accounts" value={stats.accounts} />
              <Stat label="New this week" value={stats.newThisWeek} />
              <Stat label="Active this week" value={stats.activeThisWeek} />
              <Stat label="Journals online" value={stats.journals} />
              <Stat label="Shared journals" value={stats.shares} />
              <Stat label="Space used" value={formatSize(stats.bytes)} />
            </Box>

            <Flex
              id="admin-registration"
              sx={{
                alignItems: "center",
                gap: 2,
                p: 2,
                borderRadius: "default",
                border: "1px solid",
                borderColor: stats.registrationOpen ? "border" : "red"
              }}
            >
              <Box sx={{ flex: 1 }}>
                <Text sx={{ fontWeight: "bold", display: "block" }}>
                  New sign-ups are {stats.registrationOpen ? "open" : "closed"}
                </Text>
                <Text variant="subBody" sx={{ display: "block" }}>
                  {stats.registrationLockedByEnv
                    ? "Closed by the site settings (REGISTRATION_OPEN=false on Cloudflare)."
                    : stats.registrationOpen
                    ? "Anyone with an email address can create an account."
                    : "Nobody can create a new account. Existing accounts keep working."}
                  {stats.suspended ? ` · ${stats.suspended} suspended` : ""}
                </Text>
              </Box>
              {!stats.registrationLockedByEnv && (
                <Button
                  id="admin-toggle-registration"
                  variant="secondary"
                  disabled={!!busy}
                  onClick={toggleRegistration}
                >
                  {busy === "registration" ? (
                    <Loading size={14} />
                  ) : stats.registrationOpen ? (
                    "Close sign-ups"
                  ) : (
                    "Open sign-ups"
                  )}
                </Button>
              )}
            </Flex>

            <Flex sx={{ gap: 2, flexWrap: "wrap", alignItems: "center" }}>
              <Input
                id="admin-search"
                placeholder="Search by email"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                sx={{ flex: "1 1 220px" }}
              />
              <Choice
                value={filter}
                onChange={setFilter}
                options={[
                  ["all", "All"],
                  ["active", "Active (7 days)"],
                  ["inactive", "Inactive (30+ days)"],
                  ["suspended", "Suspended"]
                ]}
              />
              <Choice
                value={sort}
                onChange={setSort}
                options={[
                  ["recent", "Newest"],
                  ["active", "Last used"],
                  ["space", "Most space"],
                  ["email", "Email"]
                ]}
              />
            </Flex>

            <Text variant="subBody">
              {shown.length} of {users.length} accounts
            </Text>
            <Flex sx={{ flexDirection: "column", gap: 1 }}>
              {shown.map((u) => (
                <Flex
                  key={u.email}
                  id={`admin-user-${u.email}`}
                  sx={{
                    alignItems: "center",
                    gap: 2,
                    p: 2,
                    border: "1px solid",
                    borderColor: u.suspended ? "red" : "border",
                    borderRadius: "default",
                    opacity: u.suspended ? 0.75 : 1,
                    flexWrap: ["wrap", "nowrap"]
                  }}
                >
                  <Account size={18} />
                  <Box sx={{ flex: 1, minWidth: 200 }}>
                    <Text
                      sx={{
                        display: "block",
                        fontWeight: "bold",
                        overflow: "hidden",
                        textOverflow: "ellipsis"
                      }}
                    >
                      {u.email}
                      {u.isAdmin && <Badge text="admin" />}
                      {u.suspended && <Badge text="suspended" red />}
                    </Text>
                    <Text variant="subBody" sx={{ display: "block" }}>
                      Joined {formatDate(u.createdAt)} · last used{" "}
                      {u.lastSeen ? getTimeAgo(u.lastSeen) : "never"} ·{" "}
                      {u.sessions} device{u.sessions === 1 ? "" : "s"} signed in
                    </Text>
                    <Text variant="subBody" sx={{ display: "block" }}>
                      {Math.max(u.journals, 1)} journal
                      {Math.max(u.journals, 1) === 1 ? "" : "s"} · {u.items}{" "}
                      encrypted items · {formatSize(u.bytes)}
                      {u.shares ? ` · shares ${u.shares}` : ""}
                      {u.sharedWithMe
                        ? ` · member of ${u.sharedWithMe} shared`
                        : ""}
                    </Text>
                  </Box>
                  {!u.isAdmin && (
                    <Flex sx={{ gap: 1, flexShrink: 0 }}>
                      {busy === u.email ? (
                        <Loading size={16} />
                      ) : (
                        <>
                          <Button
                            variant="secondary"
                            title="Sign out on every device"
                            disabled={!!busy || u.sessions === 0}
                            onClick={() => signOut(u)}
                          >
                            Sign out
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={!!busy}
                            onClick={() => suspend(u)}
                          >
                            {u.suspended ? "Reactivate" : "Suspend"}
                          </Button>
                          <Button
                            variant="secondary"
                            title="Delete this account"
                            disabled={!!busy}
                            onClick={() => remove(u)}
                          >
                            <Trash size={14} />
                          </Button>
                        </>
                      )}
                    </Flex>
                  )}
                </Flex>
              ))}
            </Flex>
          </Flex>
        )}
      </Dialog>
    );
  }
);

function Stat(props: { label: string; value: number | string }) {
  return (
    <Box
      sx={{
        p: 2,
        borderRadius: "default",
        bg: "var(--background-secondary)",
        border: "1px solid",
        borderColor: "border"
      }}
    >
      <Text sx={{ display: "block", fontSize: 22, fontWeight: "bold" }}>
        {props.value}
      </Text>
      <Text variant="subBody" sx={{ display: "block" }}>
        {props.label}
      </Text>
    </Box>
  );
}

function Badge(props: { text: string; red?: boolean }) {
  return (
    <Text
      as="span"
      sx={{
        ml: 1,
        px: 1,
        borderRadius: 100,
        fontSize: "subBody",
        fontWeight: "normal",
        color: "white",
        bg: props.red ? "red" : "accent"
      }}
    >
      {props.text}
    </Text>
  );
}

function Choice<T extends string>(props: {
  value: T;
  onChange: (value: T) => void;
  options: [T, string][];
}) {
  return (
    <Flex sx={{ gap: 1 }}>
      {props.options.map(([value, label]) => (
        <Button
          key={value}
          variant={props.value === value ? "accent" : "secondary"}
          onClick={() => props.onChange(value)}
          sx={{ px: 2, py: 1, fontSize: "subBody" }}
        >
          {label}
        </Button>
      ))}
    </Flex>
  );
}

function formatDate(t: number) {
  return new Date(t).toLocaleDateString(undefined, { dateStyle: "medium" });
}

function formatSize(bytes: number) {
  const kb = bytes / 1024;
  return kb < 1024
    ? `${Math.max(0, Math.round(kb))} KB`
    : `${(kb / 1024).toFixed(1)} MB`;
}
