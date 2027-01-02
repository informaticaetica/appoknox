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
import { AI_SCHEMA, aiMetadata, handleAi } from "./src/ai-drafts";
import { checkLimit, ipKey, recordAttempt } from "./src/limits";
import { notePageHtml } from "./src/note-page";
import type { D1Database } from "./src/types";
import {
  HttpError, ITEM_ID_RE, errorResponse, json, now, randomBase64, readJson, requireBase64, requireString,
  safeEqual, sha256
} from "./src/util";

type Env = { DB: D1Database; CODICE_ATTIVAZIONE?: string };
type Owner = { id: number; public_key: string; private_key_box: string };

const OWNER = 1;
const MAX_PUBLIC = 500;
const TRIES = { max: 10, window: 15 * 60 * 1000 };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Named like the HQ table because the shared code reads the owner from it.
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, access_state TEXT NOT NULL, public_key TEXT NOT NULL,
    private_key_box TEXT NOT NULL, key_hash TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (key TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS attempts_key ON attempts (key, at)`,
  ...AI_SCHEMA,
  `CREATE TABLE IF NOT EXISTS mailbox_notes (
    note_id TEXT PRIMARY KEY, public_name TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
    text TEXT NOT NULL, updated_at INTEGER NOT NULL)`
];

let ready: Promise<string> | undefined;
function init(db: D1Database) {
  return (ready ||= (async () => {
    await db.batch(SCHEMA.map((s) => db.prepare(s)));
    await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('secret', ?)`).bind(randomBase64(32)).run();
    return (await db.prepare(`SELECT value FROM meta WHERE key = 'secret'`).first<{ value: string }>())!.value;
  })().catch((e) => { ready = undefined; throw e; }));
}

async function authenticate(db: D1Database, request: Request) {
  const key = /^Bearer ([A-Za-z0-9+/=]{40,100})$/.exec(request.headers.get("Authorization") || "")?.[1];
  const owner = key && await db.prepare(`SELECT id, public_key, private_key_box FROM users WHERE id = ? AND key_hash = ?`)
    .bind(OWNER, await sha256(key)).first<Owner>();
  if (!owner) throw new HttpError(401, "unauthorized", "Questa chiave non apre la casella.");
  return owner;
}

/** Links the owner's first device. Needs the code chosen when the Worker was created. */
async function activate(db: D1Database, secret: string, env: Env, request: Request) {
  const expected = (env.CODICE_ATTIVAZIONE || "").trim();
  if (expected.length < 12)
    throw new HttpError(503, "no_code", "Imposta CODICE_ATTIVAZIONE in Cloudflare, con almeno 12 caratteri.");
  const limitKey = "activate:" + (await ipKey(request, secret));
  await checkLimit(db, limitKey, TRIES);
  const body = await readJson(request, 16384);
  const typed = typeof body.code === "string" ? body.code.trim() : "";
  if (!safeEqual(await sha256(typed), await sha256(expected))) {
    await recordAttempt(db, limitKey);
    throw new HttpError(403, "wrong_code", "Codice di attivazione errato.");
  }
  const key = requireBase64(body.key, "key", 32, 64);
  const publicKey = requireBase64(body.publicKey, "publicKey", 65, 65);
  const box = requireString(body.privateKeyBox, "privateKeyBox", 8192);
  const exists = await db.prepare(`SELECT 1 AS n FROM users WHERE id = ?`).bind(OWNER).first();
  if (exists && body.replace !== true)
    throw new HttpError(409, "already_active", "La casella è già attiva. Usa la chiave del primo dispositivo.");
  await db.batch([
    // Starting over: the trigger drops drafts sealed to the old key and every link.
    db.prepare(`DELETE FROM users WHERE id = ?`).bind(OWNER),
    db.prepare(`INSERT INTO users (id, access_state, public_key, private_key_box, key_hash) VALUES (?, 'active', ?, ?, ?)`)
      .bind(OWNER, publicKey, box, await sha256(key))
  ]);
  return json({ ok: true }, 201);
}

async function publication(db: D1Database, request: Request, note: string) {
  await authenticate(db, request);
  if (!ITEM_ID_RE.test(note)) throw new HttpError(400, "invalid_note");
  if (request.method === "DELETE") {
    await db.prepare(`DELETE FROM mailbox_notes WHERE note_id = ?`).bind(note).run();
    return json({ ok: true });
  }
  if (request.method === "POST") {
    const { confirmPublic, title, text, publicName } = await readJson(request, 850000);
    if (confirmPublic !== true || typeof title !== "string" || title.length > 300 || typeof text !== "string" ||
        text.length > 200000 || typeof publicName !== "string" || publicName.length < 3 || publicName.length > 60 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(publicName))
      throw new HttpError(400, "invalid_note_publication");
    const taken = await db.prepare(`SELECT 1 AS n FROM mailbox_notes WHERE public_name = ? AND note_id != ?`)
      .bind(publicName, note).first();
    if (taken) throw new HttpError(409, "public_name_taken");
    const saved = await db.prepare(`INSERT INTO mailbox_notes (note_id, public_name, title, text, updated_at)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM mailbox_notes WHERE note_id != ?) < ?
      ON CONFLICT(note_id) DO UPDATE SET public_name = excluded.public_name, title = excluded.title,
        text = excluded.text, updated_at = excluded.updated_at`)
      .bind(note, publicName, title, text, now(), note, MAX_PUBLIC).run();
    if (!saved.meta.changes) throw new HttpError(409, "too_many_public_notes");
  } else if (request.method !== "GET") throw new HttpError(405, "method_not_allowed");
  const row = await db.prepare(`SELECT public_name, updated_at FROM mailbox_notes WHERE note_id = ?`)
    .bind(note).first<{ public_name: string; updated_at: number }>();
  return json({ publication: row ? { path: "/p/" + row.public_name, updatedAt: row.updated_at } : null });
}

async function publicPage(db: D1Database, name: string, head: boolean) {
  const row = /^[a-z0-9-]{3,60}$/.test(name)
    ? await db.prepare(`SELECT title, text FROM mailbox_notes WHERE public_name = ?`)
      .bind(name).first<{ title: string; text: string }>() : null;
  return new Response(head ? null : row ? notePageHtml(row.title, row.text) : "Pubblicazione non disponibile.", {
    status: row ? 200 : 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    }
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const metadata = request.method === "GET" && aiMetadata(url);
  if (metadata) return metadata;
  const secret = await init(env.DB);
  if (path.startsWith("/p/") && (request.method === "GET" || request.method === "HEAD"))
    return publicPage(env.DB, path.slice(3), request.method === "HEAD");
  if (path === "/api/ai/status" && request.method === "GET")
    return json({ ok: true, codeSet: (env.CODICE_ATTIVAZIONE || "").trim().length >= 12,
      active: !!(await env.DB.prepare(`SELECT 1 AS n FROM users WHERE id = ?`).bind(OWNER).first()) });
  if (path === "/api/ai/activate" && request.method === "POST") return activate(env.DB, secret, env, request);
  if (path === "/api/ai/owner" && request.method === "GET") {
    const owner = await authenticate(env.DB, request);
    return json({ publicKey: owner.public_key, privateKeyBox: owner.private_key_box });
  }
  const note = /^\/api\/ai\/notes\/([^/]+)\/publication$/.exec(path);
  if (note) return publication(env.DB, request, note[1]);
  if (path.startsWith("/api/ai/")) return handleAi(env.DB, secret, request, url, path, authenticate);
  return json({ service: "Appojournal · Bozze IA" }, path ? 404 : 200);
}

// The app lives on another site. Requests carry a key, never cookies, so any
// origin may ask and only the right key gets an answer.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400"
};

export default {
  async fetch(request: Request, env: Env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const response = await route(request, env).catch(errorResponse);
    if (!new URL(request.url).pathname.startsWith("/api/ai/")) return response;
    const shared = new Response(response.body, response);
    shared.headers.set("Access-Control-Allow-Origin", "*");
    return shared;
  }
};
