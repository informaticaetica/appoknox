import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

test("HQ login, recovery, redirects and method errors preserve status and disable caching", async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../pages-hq.ts", import.meta.url))],
    bundle: true, platform: "browser", format: "esm", write: false
  });
  const { default: worker } = await import(
    "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
  const env = { ASSETS: { fetch: async () => new Response("page") } };
  for (const [path, status] of [["/",302],["/hq?app=1",200],["/hq?recupera=1",200],["/p/example",405]]) {
    const request = new Request("https://super.lucilio.it"+path, {method:status===405?"POST":"GET"});
    const res = await worker.fetch(request, env, {});
    assert.equal(res.status,status);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(res.headers.get("referrer-policy"),"no-referrer");
    assert.equal(res.headers.get("x-content-type-options"),"nosniff");
    assert.equal(res.headers.get("x-frame-options"),"DENY");
    if (status===200) assert.equal(await res.text(),"page");
    if (status===302) assert.ok(res.headers.get("location"));
  }
});
