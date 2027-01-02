// Local edition for any Apache hosting: static files, notes only in the browser.
// node scripts/build-local.mjs <empty folder> [https://mailbox address]
// Only the given mailbox may be contacted, through the Content Security Policy.
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv[2]) throw Error("Indica una cartella di destinazione vuota.");
const out = resolve(process.argv[2]);
const mailbox = process.argv[3] ? new URL(process.argv[3]).origin : "";
await mkdir(out, { recursive: true });
if ((await readdir(out)).length) throw Error("La destinazione deve essere vuota.");

function run(args, cwd, env = {}) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  if (result.error || result.status !== 0) throw result.error || Error("Comando non riuscito: " + args[0]);
}
const editor = join(root, "packages/editor");
run([join(root, "node_modules/typescript/bin/tsc"), "--noCheck", "--declaration", "false",
  "--module", "esnext", "--moduleResolution", "Bundler", "--outDir", "dist/esm"], editor);
await writeFile(join(editor, "dist/esm/package.json"), '{"type":"module"}\n');
run([join(root, "apps/web/node_modules/vite/bin/vite.js"), "build", "--outDir", out], join(root, "apps/web"),
  { PLATFORM: "web", HQ_RELEASE: "0", WORDPRESS_RELEASE: "1", PUBLIC_URL: "", AI_MAILBOX_ORIGIN: mailbox });

for (const file of await readdir(out, { recursive: true }))
  if (file.endsWith(".map") || file === "_headers") await rm(join(out, file));
const version = (await readFile(join(root, "apps/web/src/common/appo-version.ts"), "utf8"))
  .match(/APPO_VERSION = "([\d.]+)"/)[1];
await writeFile(join(out, ".htaccess"), (await readFile(join(root, "deploy/local/htaccess"), "utf8"))
  .replace("__VERSION__", version).replace("__MAILBOX__", mailbox && " " + mailbox));
// The local edition has no service worker. This one replaces and removes the
// worker of an HQ edition uploaded before to the same address.
await writeFile(join(out, "service-worker.js"), `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const name of await caches.keys())
    if (name.startsWith("notesnook") || name.startsWith("workbox")) await caches.delete(name);
  await self.registration.unregister();
})()));
`);
await copyFile(join(root, "LICENSE"), join(out, "LICENSE.txt"));
console.log("Edizione locale " + version + " pronta in " + out);
