/*
This file is part of the Notesnook project (https://super.lucilio.it/)

Copyright (C) 2023 Streetwriters (Private) Limited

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

import { Cipher } from "@notesnook/crypto";
import Database from "../index.js";
import { logger } from "../../logger.js";
import type { AiConnection, AiDraft } from "../appo-sync/index.js";
import {
  deriveRecoveryKeys,
  generateRecoveryKey,
  generateUserKeyPair,
  openSealed,
  UserKeyPair
} from "../appo-sync/keys.js";

export type AiMailboxState = {
  /** Origin of the mailbox, e.g. https://appojournal-bozze.example.workers.dev */
  origin: string;
  /** The owner's key. It opens the mailbox and the private key stored there. */
  key: string;
  authKey: string;
  keyPair: UserKeyPair;
};

export class AiMailboxError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number
  ) {
    super(message);
  }
}

/**
 * The separate mailbox used by the local edition (servers/sync/mailbox-worker).
 * Notes stay on this device. The mailbox only holds drafts from assistants,
 * encrypted for its owner, and the notes the owner made public.
 */
export class AiMailbox {
  private readonly logger = logger.scope("AiMailbox");
  constructor(private readonly db: Database) {}

  async getState() {
    return (await this.db.kv().read("aiMailbox")) || undefined;
  }

  private async requireState() {
    const state = await this.getState();
    if (!state)
      throw new AiMailboxError("La casella non è collegata.", "not_linked", 0);
    return state;
  }

  private async request<T>(
    origin: string,
    method: string,
    path: string,
    body?: unknown,
    authKey?: string
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${origin}/api/ai${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(authKey ? { Authorization: `Bearer ${authKey}` } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        credentials: "omit"
      });
    } catch {
      throw new AiMailboxError(
        "Casella non raggiungibile. Controlla la connessione e l’indirizzo.",
        "offline",
        0
      );
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new AiMailboxError(
        data?.message || `Errore della casella (${res.status})`,
        data?.error || "error",
        res.status
      );
    return data as T;
  }

  private async call<T>(method: string, path: string, body?: unknown) {
    const { origin, authKey } = await this.requireState();
    return this.request<T>(origin, method, path, body, authKey);
  }

  private origin(address: string) {
    let url: URL;
    try {
      url = new URL(address.trim());
    } catch {
      throw new AiMailboxError("Indirizzo non valido.", "invalid_address", 0);
    }
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
      throw new AiMailboxError(
        "L’indirizzo deve iniziare con https://",
        "invalid_address",
        0
      );
    return url.origin;
  }

  /** First device: makes the owner's keys and takes charge of the mailbox. */
  async activate(address: string, code: string, replace = false) {
    const origin = this.origin(address);
    const key = generateRecoveryKey();
    const { authKey, encKey } = await deriveRecoveryKeys(key);
    const keyPair = await generateUserKeyPair();
    const box = await this.db.storage().encrypt(encKey, keyPair.privateKey);
    await this.request(origin, "POST", "/activate", {
      code,
      replace,
      key: authKey,
      publicKey: keyPair.publicKey,
      privateKeyBox: JSON.stringify(box)
    });
    await this.db.kv().write("aiMailbox", { origin, key, authKey, keyPair });
  }

  /** Another device or journal: opens the mailbox with the owner's key. */
  async link(address: string, key: string) {
    const origin = this.origin(address);
    const { authKey, encKey } = await deriveRecoveryKeys(key);
    const owner = await this.request<{
      publicKey: string;
      privateKeyBox: string;
    }>(origin, "GET", "/owner", undefined, authKey);
    const privateKey = await this.db
      .storage()
      .decrypt(encKey, JSON.parse(owner.privateKeyBox) as Cipher<"base64">);
    await this.db.kv().write("aiMailbox", {
      origin,
      key,
      authKey,
      keyPair: { publicKey: owner.publicKey, privateKey }
    });
  }

  async getConnectorUrl() {
    return `${(await this.requireState()).origin}/api/ai/mcp`;
  }

  async listAiDrafts(): Promise<AiDraft[]> {
    const { keyPair } = await this.requireState();
    const { drafts } = await this.call<{
      drafts: { id: string; source: string; box: string; createdAt: number }[];
    }>("GET", "/drafts");
    return openDrafts(keyPair, drafts, (e, id) =>
      this.logger.error(e, "Could not open a draft", { id })
    );
  }

  async removeAiDraft(id: string) {
    await this.call("DELETE", `/drafts/${id}`);
  }

  async listAiConnections() {
    return (
      await this.call<{ connections: AiConnection[] }>("GET", "/connections")
    ).connections;
  }

  async removeAiConnection(id: string) {
    await this.call("DELETE", `/connections/${id}`);
  }

  async createAiPairingCode() {
    return (await this.call<{ code: string }>("POST", "/pairing")).code;
  }

  async publication(
    method: "GET" | "POST" | "DELETE",
    noteId: string,
    body?: unknown
  ) {
    return this.call<{
      publication?: { path: string; updatedAt: number } | null;
    }>(method, `/notes/${encodeURIComponent(noteId)}/publication`, body);
  }
}

/** Opens sealed drafts. One that cannot be opened is listed without its text. */
export function openDrafts(
  pair: UserKeyPair,
  drafts: { id: string; source: string; box: string; createdAt: number }[],
  onError: (error: unknown, id: string) => void
): Promise<AiDraft[]> {
  return Promise.all(
    drafts.map(async ({ box, ...draft }) => {
      try {
        const { title, content } = JSON.parse(await openSealed(pair, box));
        return { ...draft, title: String(title), content: String(content) };
      } catch (e) {
        onError(e, draft.id);
        return draft;
      }
    })
  );
}
