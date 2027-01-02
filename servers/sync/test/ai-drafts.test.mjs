import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// API reali su SQLite in memoria: collegamento OAuth, bozze cifrate, isolamento.
test("Bozze IA: collegamento, sola scrittura, cifratura e revoca", async () => {
  const { build } = createRequire(import.meta.url)("esbuild");
  const dir = await mkdtemp(join(tmpdir(), "appojournal-ai-"));
  const load = async (path, name) => {
    const out = await build({ entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
      bundle: true, platform: "browser", format: "esm", write: false });
    await writeFile(join(dir, name), out.outputFiles[0].contents);
    return import(pathToFileURL(join(dir, name)).href);
  };
  const worker = (await load("../pages-hq.ts", "worker.mjs")).default;
  // The app opens the box with its own code: the two formats must agree.
  const keys = await load("../../../packages/core/src/api/appo-sync/keys.ts", "keys.mjs");
  const sql = new DatabaseSync(":memory:");
  const DB = {
    async exec(query) { sql.exec(query); return { count: 1, duration: 0 }; },
    prepare(query) {
      let args = [];
      return {
        bind(...v) { args = v; return this; },
        first: async () => sql.prepare(query).get(...args) ?? null,
        all: async () => ({ success: true, results: sql.prepare(query).all(...args), meta: { changes: 0 } }),
        async run() {
          const stmt = sql.prepare(query);
          if (/^\s*(SELECT|PRAGMA)/i.test(query) || /\bRETURNING\b/i.test(query))
            return { success: true, results: stmt.all(...args), meta: { changes: 0 } };
          return { success: true, results: [], meta: { changes: stmt.run(...args).changes } };
        }
      };
    },
    async batch(items) {
      sql.exec("BEGIN");
      try { const r = []; for (const i of items) r.push(await i.run()); sql.exec("COMMIT"); return r; }
      catch (error) { sql.exec("ROLLBACK"); throw error; }
    }
  };
  const env = { DB, ASSETS: { fetch: async () => new Response("asset", { status: 404 }) } };
  const origin = "https://hq.example.org";
  const call = (path, { method = "GET", token, body, form } = {}) =>
    worker.fetch(new Request(origin + path, {
      method, headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : form ? { "Content-Type": "application/x-www-form-urlencoded" } : {})
      }, body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined
    }), env, { waitUntil() {} });
  const ok = async (status, ...args) => {
    const r = await call(...args);
    assert.equal(r.status, status, await r.clone().text());
    return r.json();
  };
  try {
    await call("/api/auth/params?username=a%40example.org");
    const pairs = {}, sessions = {}, ids = {};
    for (const name of ["marco", "other"]) {
      pairs[name] = await keys.generateUserKeyPair();
      ids[name] = Number(sql.prepare("INSERT INTO users (username,salt,verifier,server_salt,key_bundle,created_at,access_state,public_key) VALUES (?,?,?,?,?,?,?,?)")
        .run(name + "@example.org", "s", "v", "s", "box", Date.now(), "active", pairs[name].publicKey).lastInsertRowid);
      sessions[name] = randomBytes(32).toString("base64");
      sql.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
        .run(createHash("sha256").update(sessions[name]).digest("base64"), ids[name], Date.now() + 3600000);
    }
    const marco = sessions.marco;

    // Discovery, as an MCP client does it.
    const denied = await call("/api/ai/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "initialize" } });
    assert.equal(denied.status, 401);
    const metaUrl = /resource_metadata="([^"]+)"/.exec(denied.headers.get("www-authenticate"))[1];
    const resource = await ok(200, metaUrl.slice(origin.length));
    assert.equal(resource.resource, origin + "/api/ai/mcp");
    const as = await ok(200, "/.well-known/oauth-authorization-server");
    assert.equal(as.issuer, resource.authorization_servers[0]);
    assert.equal((await call("/.well-known/altro")).status, 404);

    await ok(400, "/api/ai/register", { method: "POST", body: { redirect_uris: ["http://evil.example/cb"] } });
    await ok(400, "/api/ai/register", { method: "POST", body: { redirect_uris: ["javascript:alert(1)"] } });
    const redirect = "https://ia.example/callback";
    const client = await ok(201, "/api/ai/register", { method: "POST",
      body: { client_name: "<b>Claude</b>", redirect_uris: [redirect] } });
    const verifier = randomBytes(32).toString("base64url");
    const q = { response_type: "code", client_id: client.client_id, redirect_uri: redirect, state: "s\"1",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      resource: resource.resource };
    const form = await call("/api/ai/authorize?" + new URLSearchParams(q));
    const html = await form.text();
    assert.equal(form.status, 200);
    assert.ok(html.includes("&lt;b&gt;Claude") && !html.includes("<b>Claude") && html.includes("ia.example"));
    assert.ok(form.headers.get("content-security-policy").includes("form-action 'self' https://ia.example;"));
    for (const bad of [{ redirect_uri: "https://evil.example/cb" }, { code_challenge_method: "plain" }, { client_id: "x" }, { resource: "https://evil.example/" }]) {
      const r = await call("/api/ai/authorize?" + new URLSearchParams({ ...q, ...bad }));
      assert.equal(r.status, 400);
      assert.equal(r.headers.get("location"), null);
    }

    await ok(401, "/api/ai/pairing", { method: "POST" });
    async function connect() {
      const { code } = await ok(200, "/api/ai/pairing", { method: "POST", token: marco });
      assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
      const r = await call("/api/ai/authorize", { method: "POST", form: { ...q, pairing_code: " " + code.toLowerCase() } });
      assert.equal(r.status, 303);
      const back = new URL(r.headers.get("location"));
      assert.equal(back.origin + back.pathname, redirect);
      assert.equal(back.searchParams.get("state"), q.state);
      assert.equal(back.searchParams.get("iss"), origin);
      // The pairing code works once.
      assert.equal((await call("/api/ai/authorize", { method: "POST", form: { ...q, pairing_code: code } })).status, 400);
      return { grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: client.client_id,
        redirect_uri: redirect, code_verifier: verifier };
    }
    await ok(400, "/api/ai/token", { method: "POST", form: { ...(await connect()), code_verifier: "wrong" } });
    const grant = await connect();
    const { access_token: token } = await ok(200, "/api/ai/token", { method: "POST", form: grant });
    await ok(400, "/api/ai/token", { method: "POST", form: grant });

    // The assistant's token opens nothing but the mailbox.
    for (const [path, method] of [["/api/ai/drafts", "GET"], ["/api/ai/connections", "GET"], ["/api/ai/pairing", "POST"],
      ["/api/account", "GET"], ["/api/spaces", "GET"], ["/api/sync/pull", "GET"], ["/api/spaces/main/publication", "GET"]])
      assert.equal((await call(path, { method, token })).status, 401, path);
    assert.equal((await call("/api/ai/mcp", { method: "POST", token: marco, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401);

    const rpc = async (method, params, id = 1) => (await ok(200, "/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id, method, params } }));
    assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
    assert.equal((await call("/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status, 202);
    assert.equal((await call("/api/ai/mcp", { token })).status, 405);
    assert.deepEqual((await rpc("tools/list")).result.tools.map((t) => t.name), ["create_draft", "list_shared_notes", "read_shared_note", "propose_note_update"]);
    assert.ok((await rpc("nope")).error);
    const draft = (args) => rpc("tools/call", { name: "create_draft", arguments: args });
    assert.equal((await draft({ title: "", content: "x" })).result.isError, true);
    assert.equal((await draft({ title: "x", content: "y".repeat(100001) })).result.isError, true);
    assert.equal((await draft({ title: "Perché", content: "Testo **segreto** 🌱" })).result.isError, false);

    const { drafts } = await ok(200, "/api/ai/drafts", { token: marco });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].source, "<b>Claude</b>");
    assert.ok(!JSON.stringify(sql.prepare("SELECT * FROM ai_drafts").all()).includes("segreto"));
    assert.deepEqual(JSON.parse(await keys.openSealed(pairs.marco, drafts[0].box)), { title: "Perché", content: "Testo **segreto** 🌱" });
    await assert.rejects(keys.openSealed(pairs.other, drafts[0].box));
    assert.equal((await ok(200, "/api/ai/drafts", { token: sessions.other })).drafts.length, 0);
    await ok(200, "/api/ai/drafts/" + drafts[0].id, { method: "DELETE", token: sessions.other });
    assert.equal((await ok(200, "/api/ai/drafts", { token: marco })).drafts.length, 1);
    await ok(200, "/api/ai/drafts/" + drafts[0].id, { method: "DELETE", token: marco });
    assert.equal((await ok(200, "/api/ai/drafts", { token: marco })).drafts.length, 0);

    // A note is readable only by the assistant it was shared with.
    const tool = async (name, args = {}, t = token) => {
      const { result } = await ok(200, "/api/ai/mcp", { method: "POST", token: t,
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
      return { error: result.isError, text: result.content[0].text };
    };
    const key = marco, mine = (await ok(200, "/api/ai/connections", { token: key })).connections;
    sql.prepare(`INSERT INTO ai_connections (id, user_id, token_hash, name, created_at, expires_at) VALUES (?, ?, ?, 'Altra', 1, ?)`)
      .run("b".repeat(24), ids.marco, createHash("sha256").update("appoai_" + "x".repeat(43)).digest("base64"), Date.now() + 1e6);
    const other = "appoai_" + "x".repeat(43);
    const v1 = "v".repeat(43), v2 = "w".repeat(43);
    const copy = { title: "Piano", content: "Testo di prima", version: v1, connectionId: mine[0].id };
    assert.match((await tool("list_shared_notes")).text, /No notes/);
    await ok(401, "/api/ai/shared/nota1", { method: "POST", token, body: copy });
    await ok(401, "/api/ai/shared", { token });
    await ok(404, "/api/ai/shared/nota1", { method: "POST", token: sessions.other, body: copy });
    await ok(404, "/api/ai/shared/nota1", { method: "POST", token: key, body: { ...copy, connectionId: "c".repeat(24) } });
    await ok(201, "/api/ai/shared/nota1", { method: "POST", token: key, body: copy });
    assert.equal(JSON.parse((await tool("list_shared_notes")).text).notes[0].id, "nota1");
    assert.equal(JSON.parse((await tool("read_shared_note", { id: "nota1" })).text).content, "Testo di prima");
    for (const [name, args] of [["read_shared_note", { id: "nota1" }], ["propose_note_update", { id: "nota1", version: v1, content: "x" }]])
      assert.equal((await tool(name, args, other)).error, true);
    assert.match((await tool("list_shared_notes", {}, other)).text, /No notes/);

    // A proposal is sealed, needs the version that was read, and replaces the older one.
    assert.equal((await tool("propose_note_update", { id: "nota1", version: v2, content: "nuovo" })).error, true);
    assert.equal((await tool("propose_note_update", { id: "nota1", version: v1, content: "Testo di prima" })).error, true);
    assert.equal((await tool("propose_note_update", { id: "nota1", version: v1, content: "riservato uno" })).error, false);
    assert.equal((await tool("propose_note_update", { id: "nota1", version: v1, content: "riservato due" })).error, false);
    const state = await ok(200, "/api/ai/shared", { token: key });
    assert.equal(state.proposals.length, 1);
    assert.equal(state.proposals[0].version, v1);
    assert.ok(!JSON.stringify(state).includes("riservato") && !JSON.stringify(state).includes("Testo di prima"));
    await ok(401, "/api/ai/proposals/" + state.proposals[0].id, { method: "DELETE", token });
    assert.deepEqual(JSON.parse(await keys.openSealed(pairs.marco, state.proposals[0].box)),
      { title: "Piano", content: "riservato due", summary: "" });
    const theirs = await ok(200, "/api/ai/shared", { token: sessions.other });
    assert.deepEqual([theirs.shared.length, theirs.proposals.length], [0, 0]);
    await ok(200, "/api/ai/proposals/" + state.proposals[0].id, { method: "DELETE", token: sessions.other });
    assert.equal((await ok(200, "/api/ai/shared", { token: key })).proposals.length, 1);
    await ok(200, "/api/ai/proposals/" + state.proposals[0].id, { method: "DELETE", token: key });

    // Sharing ends when the owner stops it, when it expires and with the connection.
    await ok(200, "/api/ai/shared/nota1", { method: "DELETE", token: key });
    assert.equal((await tool("read_shared_note", { id: "nota1" })).error, true);
    await ok(201, "/api/ai/shared/nota1", { method: "POST", token: key, body: copy });
    sql.prepare(`UPDATE ai_shared SET expires_at = 1`).run();
    assert.equal((await tool("read_shared_note", { id: "nota1" })).error, true);
    assert.equal((await ok(200, "/api/ai/shared", { token: key })).shared.length, 0);
    assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM ai_shared`).get().n, 0);
    await ok(201, "/api/ai/shared/nota1", { method: "POST", token: key, body: { ...copy, connectionId: "b".repeat(24) } });
    await ok(200, "/api/ai/connections/" + "b".repeat(24), { method: "DELETE", token: key });
    assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM ai_shared`).get().n, 0);
    await ok(201, "/api/ai/shared/nota1", { method: "POST", token: key, body: copy });
    await tool("propose_note_update", { id: "nota1", version: v1, content: "ultima" });


    // Limits: 50 waiting drafts, then the assistant is told to stop.
    for (let i = 0; i < 50; i++) assert.equal((await draft({ title: "n" + i, content: "x" })).result.isError, false);
    assert.equal((await draft({ title: "troppe", content: "x" })).result.isError, true);

    // Suspension and revocation close the door at once.
    sql.prepare("UPDATE users SET access_state='suspended' WHERE id=?").run(ids.marco);
    assert.equal((await call("/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401);
    sql.prepare("UPDATE users SET access_state='active' WHERE id=?").run(ids.marco);
    const { connections } = await ok(200, "/api/ai/connections", { token: marco });
    assert.equal(connections.length, 1);
    assert.ok(connections[0].lastUsedAt && !("token_hash" in connections[0]));
    await ok(200, "/api/ai/connections/" + connections[0].id, { method: "DELETE", token: marco });
    assert.equal((await call("/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401);

    // Guessing pairing codes is capped, and the cap answers with a page.
    let last;
    for (let i = 0; i < 11; i++) last = await call("/api/ai/authorize", { method: "POST", form: { ...q, pairing_code: "AAAAA-AAAA" + i } });
    assert.equal(last.status, 429);
    sql.prepare("DELETE FROM users WHERE id=?").run(ids.marco);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM ai_drafts").get().n, 0);
    for (const table of ["ai_shared", "ai_proposals"])
      assert.equal(sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  } finally { sql.close(); await rm(dir, { recursive: true, force: true }); }
});
