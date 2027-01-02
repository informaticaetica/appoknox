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

// "Bozze IA": a write-only mailbox for AI assistants.
//
// An assistant signs in with OAuth, but never sees the account password: the
// owner types a one-time code shown by the app. The token it gets opens only
// the MCP endpoint below, whose single tool leaves a draft. There is no way to
// read, change or publish notes with it. Each draft is sealed to the owner's
// public key as soon as it arrives, so it is stored unreadable, and it becomes
// a note only when the owner approves it on their device.
import { authenticate, checkLimit, ipKey, recordAttempt } from "./auth";
import { D1Database } from "./types";
import {
  HttpError, fromBase64, hmac, json, now, randomBase64, readJson, sha256, toBase64
} from "./util";

const MINUTE = 60 * 1000;
const PAIR_TTL = 10 * MINUTE;
const CODE_TTL = 5 * MINUTE;
const TOKEN_TTL = 180 * 24 * 60 * MINUTE;
const MAX_CONNECTIONS = 10;
export const MAX_PENDING = 50;
export const MAX_TITLE = 300;
export const MAX_CONTENT = 100000;
const DRAFTS_PER_HOUR = { max: 60, window: 60 * MINUTE };
const PAIR_ATTEMPTS = { max: 10, window: 15 * MINUTE };
const REGISTRATIONS = { max: 30, window: 60 * MINUTE };
const SCOPE = "drafts:write";
const MCP_PATH = "/api/ai/mcp";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export const AI_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ai_clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ai_pairing (
    user_id INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ai_codes (
    code_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ai_connections (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS ai_drafts (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, source TEXT NOT NULL,
    box TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ai_drafts_user ON ai_drafts (user_id, created_at)`,
  `CREATE TRIGGER IF NOT EXISTS ai_user_cleanup AFTER DELETE ON users BEGIN
    DELETE FROM ai_pairing WHERE user_id = OLD.id;
    DELETE FROM ai_codes WHERE user_id = OLD.id;
    DELETE FROM ai_connections WHERE user_id = OLD.id;
    DELETE FROM ai_drafts WHERE user_id = OLD.id; END`
];

const urlSafe = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomToken = () => urlSafe(randomBase64(32));
export const hexId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
const cleanName = (value: unknown) =>
  (typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim().slice(0, 60) : "") || "IA";
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** More tools for the same connector, kept in a file of their own. */
export type AiExtension = {
  schema: string[];
  tools: { name: string }[];
  /** HTML for the page where the owner connects an assistant. */
  consent: string;
  /** Undefined when the tool is not one of its own. */
  call(db: D1Database, connection: Connection, name: string, args: Record<string, unknown>):
    Promise<{ text?: string; error?: string } | undefined>;
  /** Undefined when the request is not one of its own. */
  handle(db: D1Database, request: Request, path: string): Promise<Response | undefined>;
};

/* ------------------------- The owner's side (app) ------------------------- */

// No 0/O or 1/I/L: the code is read from one screen and typed in another.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

async function newPairingCode(db: D1Database, secret: string, request: Request) {
  const user = await authenticate(db, request);
  if (!user.public_key) throw new HttpError(409, "user_has_no_keys");
  let code = "";
  while (code.length < 10) {
    const [n] = crypto.getRandomValues(new Uint8Array(1));
    if (n < ALPHABET.length * 8) code += ALPHABET[n % ALPHABET.length];
  }
  const expiresAt = now() + PAIR_TTL;
  await db.prepare(`INSERT INTO ai_pairing (user_id, code_hash, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at`)
    .bind(user.id, await hmac(secret, "ai-pair:" + code), expiresAt).run();
  return json({ code: code.slice(0, 5) + "-" + code.slice(5), expiresAt });
}

async function listConnections(db: D1Database, request: Request) {
  const user = await authenticate(db, request);
  const rows = await db.prepare(`SELECT id, name, created_at AS createdAt, expires_at AS expiresAt,
    last_used_at AS lastUsedAt FROM ai_connections WHERE user_id = ? AND expires_at > ? ORDER BY created_at`)
    .bind(user.id, now()).all();
  return json({ connections: rows.results });
}

async function listDrafts(db: D1Database, request: Request) {
  const user = await authenticate(db, request);
  const rows = await db.prepare(`SELECT id, source, box, created_at AS createdAt
    FROM ai_drafts WHERE user_id = ? ORDER BY created_at`).bind(user.id).all();
  return json({ drafts: rows.results });
}

async function removeOwned(db: D1Database, request: Request, table: "ai_connections" | "ai_drafts", id: string) {
  const user = await authenticate(db, request);
  await db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND id = ?`).bind(user.id, id).run();
  return json({ ok: true });
}

/* --------------------------------- OAuth --------------------------------- */

/** Discovery documents. Returns undefined for any other well-known path. */
export function aiMetadata(url: URL): Response | undefined {
  const { origin, pathname } = url;
  if (pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource" + MCP_PATH)
    return json({
      resource: origin + MCP_PATH,
      resource_name: "Appojournal · Bozze IA",
      authorization_servers: [origin],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"]
    });
  if (pathname === "/.well-known/oauth-authorization-server")
    return json({
      issuer: origin,
      authorization_endpoint: origin + "/api/ai/authorize",
      token_endpoint: origin + "/api/ai/token",
      registration_endpoint: origin + "/api/ai/register",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: [SCOPE]
    });
  return undefined;
}

function oauthError(error: string, description: string, status = 400) {
  return json({ error, error_description: description }, status);
}

function validRedirect(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    return url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
  } catch { return false; }
}

async function registerClient(db: D1Database, secret: string, request: Request) {
  const limitKey = "ai-register:" + (await ipKey(request, secret));
  await checkLimit(db, limitKey, REGISTRATIONS);
  await recordAttempt(db, limitKey);
  const body = await readJson(request, 16384);
  const redirects = body.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || !redirects.every(validRedirect))
    return oauthError("invalid_redirect_uri", "redirect_uris must be HTTPS addresses");
  const id = randomToken();
  const name = cleanName(body.client_name);
  const t = now();
  await db.batch([
    // Registrations never completed are dropped after a year.
    db.prepare(`DELETE FROM ai_clients WHERE created_at < ?`).bind(t - 365 * 24 * 60 * MINUTE),
    db.prepare(`INSERT INTO ai_clients (id, name, redirects, created_at) VALUES (?, ?, ?, ?)`)
      .bind(id, name, JSON.stringify(redirects), t)
  ]);
  return json({
    client_id: id, client_id_issued_at: Math.floor(t / 1000), client_name: name,
    redirect_uris: redirects, grant_types: ["authorization_code"], response_types: ["code"],
    token_endpoint_auth_method: "none", scope: SCOPE
  }, 201);
}

type AuthRequest = {
  clientId: string; name: string; redirectUri: string; challenge: string; state: string; resource: string;
};

async function authRequest(db: D1Database, url: URL, p: URLSearchParams): Promise<AuthRequest> {
  const clientId = p.get("client_id") || "";
  const redirectUri = p.get("redirect_uri") || "";
  const client = await db.prepare(`SELECT name, redirects FROM ai_clients WHERE id = ?`)
    .bind(clientId).first<{ name: string; redirects: string }>();
  // Never redirect to an address that was not registered.
  if (!client || !(JSON.parse(client.redirects) as string[]).includes(redirectUri))
    throw new HttpError(400, "invalid_client", "Richiesta di collegamento non riconosciuta. Riprova dall’IA.");
  const challenge = p.get("code_challenge") || "";
  const state = p.get("state") || "";
  const resource = p.get("resource") || "";
  if (p.get("response_type") !== "code" || p.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) || state.length > 2000 ||
      (resource && resource.replace(/\/$/, "") !== url.origin + MCP_PATH && resource.replace(/\/$/, "") !== url.origin))
    throw new HttpError(400, "invalid_request", "Richiesta di collegamento non valida. Riprova dall’IA.");
  return { clientId, name: client.name, redirectUri, challenge, state, resource };
}

function page(body: string, status: number, redirectUri?: string) {
  const target = redirectUri ? " " + new URL(redirectUri).origin : "";
  return new Response(`<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Collega un’IA · Appojournal</title>
<style>body{margin:0;background:#eef3f8;color:#17324d;font:17px/1.5 system-ui,sans-serif}main{max-width:460px;margin:6vh auto;padding:24px;background:#fff;border-radius:12px;overflow-wrap:anywhere}
h1{font-size:24px;line-height:1.25}input{box-sizing:border-box;width:100%;padding:12px;font:20px ui-monospace,monospace;letter-spacing:2px;text-transform:uppercase}
button{margin-top:16px;width:100%;padding:12px;font:inherit;font-weight:600;color:#fff;background:#20547b;border:0;border-radius:8px}.e{color:#a11}</style></head>
<body><main>${body}</main></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
      // Browsers apply form-action to the redirect that follows the form too.
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${target}; frame-ancestors 'none'; base-uri 'none'`
    }
  });
}

function consentPage(r: AuthRequest, extension?: AiExtension, error = "", status = 200) {
  const fields: Record<string, string> = {
    response_type: "code", client_id: r.clientId, redirect_uri: r.redirectUri,
    code_challenge: r.challenge, code_challenge_method: "S256", state: r.state, resource: r.resource
  };
  return page(`<h1>Collegare ${escapeHtml(r.name)}?</h1>
<p>Potrà soltanto <strong>lasciare bozze</strong> da approvare. Non potrà ${extension ? "" : "leggere, "}modificare o pubblicare le tue note.</p>
${extension ? extension.consent : ""}
<p>Indirizzo di ritorno: <strong>${escapeHtml(new URL(r.redirectUri).host)}</strong>. Continua solo se hai avviato tu il collegamento.</p>
${error ? `<p class="e" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/api/ai/authorize">${Object.entries(fields).map(([k, v]) =>
    `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join("")}
<label for="code">Codice da Appojournal, in Bozze IA → Collega un’IA</label>
<input id="code" name="pairing_code" required maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false">
<button>Collega</button></form>`, status, r.redirectUri);
}

async function authorize(db: D1Database, secret: string, request: Request, url: URL, extension?: AiExtension) {
  try {
    if (request.method === "GET") return consentPage(await authRequest(db, url, url.searchParams), extension);
    const text = await request.text();
    if (text.length > 16384) throw new HttpError(413, "too_large", "Richiesta troppo grande.");
    const form = new URLSearchParams(text);
    const r = await authRequest(db, url, form);
    const limitKey = "ai-pair:" + (await ipKey(request, secret));
    await checkLimit(db, limitKey, PAIR_ATTEMPTS);
    const typed = (form.get("pairing_code") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const t = now();
    // Deleting and returning in one step makes the code single-use.
    const pair = (await db.prepare(`DELETE FROM ai_pairing WHERE code_hash = ? AND expires_at > ? RETURNING user_id`)
      .bind(await hmac(secret, "ai-pair:" + typed), t).all<{ user_id: number }>()).results[0];
    if (!pair) {
      await recordAttempt(db, limitKey);
      return consentPage(r, extension, "Codice errato o scaduto. Creane uno nuovo in Appojournal.", 400);
    }
    const code = randomToken();
    await db.batch([
      db.prepare(`DELETE FROM ai_codes WHERE expires_at < ?`).bind(t),
      db.prepare(`INSERT INTO ai_codes (code_hash, user_id, client_id, redirect_uri, challenge, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(await sha256(code), pair.user_id, r.clientId, r.redirectUri, r.challenge, t + CODE_TTL)
    ]);
    const back = new URL(r.redirectUri);
    back.searchParams.set("code", code);
    if (r.state) back.searchParams.set("state", r.state);
    back.searchParams.set("iss", url.origin);
    return new Response(null, { status: 303, headers: {
      Location: back.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"
    } });
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    const message = e.status === 429 ? "Troppi tentativi. Riprova tra 15 minuti." : e.message;
    return page(`<h1>Collegamento non riuscito</h1><p>${escapeHtml(message)}</p>`, e.status);
  }
}

async function exchangeCode(db: D1Database, request: Request) {
  const text = await request.text();
  if (text.length > 16384) return oauthError("invalid_request", "Request too large", 413);
  const form = new URLSearchParams(text);
  if (form.get("grant_type") !== "authorization_code")
    return oauthError("unsupported_grant_type", "Only authorization_code is supported");
  const t = now();
  const row = (await db.prepare(`DELETE FROM ai_codes WHERE code_hash = ?
    RETURNING user_id, client_id, redirect_uri, challenge, expires_at`)
    .bind(await sha256(form.get("code") || "")).all<{
      user_id: number; client_id: string; redirect_uri: string; challenge: string; expires_at: number;
    }>()).results[0];
  const proof = urlSafe(await sha256(form.get("code_verifier") || ""));
  if (!row || row.expires_at <= t || row.client_id !== form.get("client_id") ||
      row.redirect_uri !== form.get("redirect_uri") || row.challenge !== proof)
    return oauthError("invalid_grant", "The code is wrong, used or expired");
  const client = await db.prepare(`SELECT name FROM ai_clients WHERE id = ?`)
    .bind(row.client_id).first<{ name: string }>();
  const token = "appoai_" + randomToken();
  await db.prepare(`DELETE FROM ai_connections WHERE expires_at < ?`).bind(t).run();
  const added = await db.prepare(`INSERT INTO ai_connections (id, user_id, token_hash, name, created_at, expires_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM ai_connections WHERE user_id = ?) < ?`)
    .bind(hexId(), row.user_id, await sha256(token), cleanName(client?.name), t, t + TOKEN_TTL,
      row.user_id, MAX_CONNECTIONS).run();
  if (!added.meta.changes) return oauthError("invalid_grant", "Too many connected assistants");
  return json({ access_token: token, token_type: "Bearer", expires_in: TOKEN_TTL / 1000, scope: SCOPE });
}

/* ---------------------------------- MCP ---------------------------------- */

const SEAL_INFO = "appojournal sealed box";

/** Same format as `sealTo` in packages/core/src/api/appo-sync/keys.ts. */
export async function sealTo(publicKey: string, text: string) {
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;
  const recipient = await crypto.subtle.importKey("raw", fromBase64(publicKey), ecdh, false, []);
  const eph = (await crypto.subtle.generateKey(ecdh, true, ["deriveBits"])) as CryptoKeyPair;
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: recipient }, eph.privateKey, 256);
  const ephPublic = new Uint8Array((await crypto.subtle.exportKey("raw", eph.publicKey)) as ArrayBuffer);
  const enc = new TextEncoder();
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("appojournal"), info: enc.encode(`${SEAL_INFO} ${publicKey}`) },
    ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: ephPublic }, key, enc.encode(text));
  return JSON.stringify({ v: 1, e: toBase64(ephPublic), iv: toBase64(iv), c: toBase64(new Uint8Array(cipher)) });
}

const TOOL = {
  name: "create_draft",
  title: "Lascia una bozza",
  description: "Leaves a draft in the user's Appojournal inbox. The user reviews every draft in the app and decides " +
    "whether to keep it in their private journal and, separately, whether to make it public. This tool does not " +
    "publish anything and cannot read the journal. Call it once per text, only when the user asks for it.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: MAX_TITLE, description: "Title of the note" },
      content: { type: "string", minLength: 1, maxLength: MAX_CONTENT,
        description: "Full text. Simple Markdown is supported: headings, lists, bold, italic, links." }
    },
    required: ["title", "content"],
    additionalProperties: false
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
};

export type Connection = { id: string; user_id: number; name: string; public_key: string | null };

/** Counts one more text from this assistant, or says why it has to wait. */
export async function allowDraft(db: D1Database, connection: Connection) {
  if (!connection.public_key) return "The account is not ready to receive drafts.";
  const limitKey = "ai-draft:" + connection.id;
  try { await checkLimit(db, limitKey, DRAFTS_PER_HOUR); }
  catch { return "Too many drafts in the last hour. Try again later."; }
  await recordAttempt(db, limitKey);
}

async function createDraft(db: D1Database, connection: Connection, args: Record<string, unknown>) {
  const title = typeof args.title === "string" ? args.title.trim() : "";
  const content = typeof args.content === "string" ? args.content.trim() : "";
  if (!title || title.length > MAX_TITLE) return `The title must have 1 to ${MAX_TITLE} characters.`;
  if (!content || content.length > MAX_CONTENT) return `The content must have 1 to ${MAX_CONTENT} characters.`;
  const refused = await allowDraft(db, connection);
  if (refused) return refused;
  const box = await sealTo(connection.public_key!, JSON.stringify({ title, content }));
  const added = await db.prepare(`INSERT INTO ai_drafts (id, user_id, source, box, created_at)
    SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM ai_drafts WHERE user_id = ?) < ?`)
    .bind(hexId(), connection.user_id, connection.name, box, now(), connection.user_id, MAX_PENDING).run();
  return added.meta.changes ? undefined
    : `The inbox already holds ${MAX_PENDING} drafts. The user must review some of them first.`;
}

async function mcp(db: D1Database, request: Request, url: URL, extension?: AiExtension) {
  const token = /^Bearer (appoai_[A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") || "")?.[1];
  const connection = token ? await db.prepare(`SELECT c.id, c.user_id, c.name, u.public_key FROM ai_connections c
    JOIN users u ON u.id = c.user_id WHERE c.token_hash = ? AND c.expires_at > ? AND u.access_state = 'active'`)
    .bind(await sha256(token), now()).first<Connection>() : null;
  if (!connection) {
    const denied = json({ error: "unauthorized" }, 401);
    denied.headers.set("WWW-Authenticate",
      `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource${MCP_PATH}", scope="${SCOPE}"`);
    return denied;
  }
  if (request.method !== "POST") {
    const response = json({ error: "method_not_allowed" }, 405);
    response.headers.set("Allow", "POST");
    return response;
  }
  const message = await readJson(request, 500000);
  const { id, method } = message;
  const reply = (result: unknown) => json({ jsonrpc: "2.0", id, result });
  const fail = (code: number, text: string, status = 200) =>
    json({ jsonrpc: "2.0", id: id ?? null, error: { code, message: text } }, status);
  if (Array.isArray(message) || message.jsonrpc !== "2.0" || typeof method !== "string")
    return fail(-32600, "Invalid request", 400);
  if (id === undefined) return new Response(null, { status: 202 });
  const params = (message.params && typeof message.params === "object" ? message.params : {}) as Record<string, unknown>;
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOLS.includes(params.protocolVersion as string) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "appojournal-bozze", title: "Appojournal · Bozze IA", version: "1.0.0" }
      });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: [TOOL, ...(extension?.tools || [])] });
    case "tools/call": {
      const extra = extension?.tools.some((tool) => tool.name === params.name);
      if (params.name !== TOOL.name && !extra) return fail(-32602, "Unknown tool");
      await db.prepare(`UPDATE ai_connections SET last_used_at = ? WHERE id = ?`).bind(now(), connection.id).run();
      const args = (params.arguments || {}) as Record<string, unknown>;
      if (extra) {
        const result = await extension!.call(db, connection, params.name as string, args);
        return reply({ content: [{ type: "text", text: result?.error || result?.text || "" }], isError: !!result?.error });
      }
      const error = await createDraft(db, connection, args);
      return reply({
        content: [{ type: "text", text: error ||
          "Draft left in the Appojournal inbox. It is not a note and not public until the user approves it in the app." }],
        isError: !!error
      });
    }
    default: return fail(-32601, "Method not found");
  }
}

/** Handles every request under /api/ai/. */
export async function handleAi(db: D1Database, secret: string, request: Request, url: URL, path: string, extension?: AiExtension) {
  if (path === MCP_PATH) return mcp(db, request, url, extension);
  switch (`${request.method} ${path}`) {
    case "POST /api/ai/register": return registerClient(db, secret, request);
    case "GET /api/ai/authorize":
    case "POST /api/ai/authorize": return authorize(db, secret, request, url, extension);
    case "POST /api/ai/token": return exchangeCode(db, request);
    case "POST /api/ai/pairing": return newPairingCode(db, secret, request);
    case "GET /api/ai/connections": return listConnections(db, request);
    case "GET /api/ai/drafts": return listDrafts(db, request);
  }
  const item = /^\/api\/ai\/(connections|drafts)\/([0-9a-f]{24})$/.exec(path);
  if (item && request.method === "DELETE")
    return removeOwned(db, request, item[1] === "drafts" ? "ai_drafts" : "ai_connections", item[2]);
  const handled = await extension?.handle(db, request, path);
  if (handled) return handled;
  throw new HttpError(404, "not_found");
}
