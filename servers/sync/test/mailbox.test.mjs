import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const sha = (v) => createHash("sha256").update(v).digest("base64url");

// Prova il file distribuito, non solo il sorgente da cui nasce.
test("Casella separata: attivazione, bozze, pagine pubbliche e isolamento", async () => {
  const dir = await mkdtemp(join(tmpdir(), "appojournal-mailbox-"));
  const sql = new DatabaseSync(":memory:");
  try {
    spawnSync(process.execPath, [path("../../../scripts/build-mailbox.mjs"), join(dir, "fresh.js")]);
    assert.equal(await readFile(join(dir, "fresh.js"), "utf8"), await readFile(path("../../../deploy/bozze/worker.js"), "utf8"),
      "deploy/bozze/worker.js non è aggiornato: eseguire node scripts/build-mailbox.mjs");
    await copyFile(path("../../../deploy/bozze/worker.js"), join(dir, "worker.mjs"));
    const worker = (await import(pathToFileURL(join(dir, "worker.mjs")).href)).default;
    const DB = {
      prepare(query) {
        let args = [];
        return {
          bind(...v) { args = v; return this; },
          first: async () => sql.prepare(query).get(...args) ?? null,
          all: async () => ({ results: sql.prepare(query).all(...args), meta: { changes: 0 } }),
          run: async () => ({ results: [], meta: { changes: sql.prepare(query).run(...args).changes } })
        };
      },
      async batch(items) { const r = []; for (const i of items) r.push(await i.run()); return r; }
    };
    const env = { DB, CODICE_ATTIVAZIONE: "codice-di-prova-123" };
    const O = "https://bozze.example.workers.dev";
    const call = (p, { method = "GET", token, body, form, e = env } = {}) => worker.fetch(new Request(O + p, { method,
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined }), e);
    const ok = async (status, ...a) => {
      const r = await call(...a);
      assert.equal(r.status, status, await r.clone().text());
      return r.json();
    };
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
    const key = randomBytes(32).toString("base64"), key2 = randomBytes(32).toString("base64");
    const start = { code: env.CODICE_ATTIVAZIONE, key, publicKey, privateKeyBox: "box" };

    // Nobody can take charge without the code, or when no code was set.
    await ok(503, "/api/ai/activate", { method: "POST", body: { ...start, code: "" }, e: { DB } });
    await ok(403, "/api/ai/activate", { method: "POST", body: { ...start, code: "sbagliato" } });
    await ok(401, "/api/ai/pairing", { method: "POST", token: key });
    await ok(201, "/api/ai/activate", { method: "POST", body: start });
    await ok(409, "/api/ai/activate", { method: "POST", body: { ...start, key: key2 } });
    await ok(401, "/api/ai/owner", { token: key2 });
    assert.equal((await ok(200, "/api/ai/owner", { token: key })).privateKeyBox, "box");
    const pre = await call("/api/ai/drafts", { method: "OPTIONS" });
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
    assert.equal((await call("/api/ai/drafts", { token: key2 })).headers.get("access-control-allow-origin"), "*");

    const client = await ok(201, "/api/ai/register", { method: "POST", body: { client_name: "ChatGPT", redirect_uris: ["https://ia.example/cb"] } });
    const { code } = await ok(200, "/api/ai/pairing", { method: "POST", token: key });
    const verifier = randomBytes(32).toString("base64url");
    const done = await call("/api/ai/authorize", { method: "POST", form: { response_type: "code", client_id: client.client_id,
      redirect_uri: "https://ia.example/cb", code_challenge: sha(verifier), code_challenge_method: "S256", pairing_code: code } });
    assert.equal(done.status, 303);
    const { access_token: token } = await ok(200, "/api/ai/token", { method: "POST", form: { grant_type: "authorization_code",
      code: new URL(done.headers.get("location")).searchParams.get("code"), client_id: client.client_id,
      redirect_uri: "https://ia.example/cb", code_verifier: verifier } });
    const said = await ok(200, "/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "create_draft", arguments: { title: "Prova", content: "segreto" } } } });
    assert.equal(said.result.isError, false);
    const { drafts } = await ok(200, "/api/ai/drafts", { token: key });
    assert.equal(drafts.length, 1);
    assert.ok(!drafts[0].box.includes("segreto"));

    // The assistant cannot read or publish. Only the owner can, with consent.
    const pub = { title: "<b>T</b>", text: "ciao", publicName: "una-nota", confirmPublic: true };
    for (const p of ["/api/ai/owner", "/api/ai/drafts", "/api/ai/notes/n1/publication"]) await ok(401, p, { token });
    await ok(401, "/api/ai/notes/n1/publication", { method: "POST", token, body: pub });
    await ok(400, "/api/ai/notes/n1/publication", { method: "POST", token: key, body: { ...pub, confirmPublic: false } });
    assert.equal((await call("/p/una-nota")).status, 404);
    assert.equal((await ok(200, "/api/ai/notes/n1/publication", { method: "POST", token: key, body: pub })).publication.path, "/p/una-nota");
    await ok(409, "/api/ai/notes/n2/publication", { method: "POST", token: key, body: pub });
    const html = await (await call("/p/una-nota")).text();
    assert.ok(html.includes("&lt;b&gt;T") && !html.includes("<b>T"));
    await ok(200, "/api/ai/notes/n1/publication", { method: "DELETE", token: key });
    assert.equal((await call("/p/una-nota")).status, 404);

    // Starting over drops the old key, drafts and links.
    await ok(201, "/api/ai/activate", { method: "POST", body: { ...start, key: key2, replace: true } });
    await ok(401, "/api/ai/owner", { token: key });
    assert.equal((await ok(200, "/api/ai/drafts", { token: key2 })).drafts.length, 0);
    await ok(401, "/api/ai/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: 1, method: "ping" } });
    for (let i = 0; i < 10; i++) await call("/api/ai/activate", { method: "POST", body: { ...start, code: "no" + i } });
    await ok(429, "/api/ai/activate", { method: "POST", body: start });
  } finally { sql.close(); await rm(dir, { recursive: true, force: true }); }
});
