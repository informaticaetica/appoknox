// Better Auth (step 1): existing accounts sign in at /api/auth/sign-in/email
// and the session cookie works on the sync API. Start the server first with
//   npm run dev   (in servers/sync)
// then run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";

const BASE = process.env.SYNC_URL || "http://127.0.0.1:8788";
const b64 = (n) => randomBytes(n).toString("base64");

async function call(method, path, { token, cookie, body, origin = BASE } = {}) {
  const headers = { Origin: origin };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : await res.text();
  const cookies = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="));
  return {
    status: res.status,
    data,
    cookies,
    setCookie: res.headers.getSetCookie(),
    authToken: res.headers.get("set-auth-token")
  };
}

const signIn = (email, password, extra = {}) =>
  call("POST", "/api/auth/sign-in/email", { body: { email, password }, ...extra });

async function register(email, authKey = b64(32)) {
  const res = await call("POST", "/api/auth/register", {
    body: { username: email, salt: b64(16), authKey, keyBundle: "kb" }
  });
  assert.equal(res.status, 201);
  return { token: res.data.token, authKey };
}

const newEmail = (p = "ba") =>
  p + randomBytes(4).toString("hex") + "@example.com";

// RFC 6238 code, to test two-step sign-in.
function totp(base32) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32.replace(/=+$/, "").toUpperCase())
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

test("an existing account signs in with Better Auth; the cookie works on sync", async () => {
  const email = newEmail();
  const { token, authKey } = await register(email);
  await call("POST", "/api/sync/push", { token, body: { items: [{ id: "n1", data: "x" }] } });

  assert.equal((await signIn(email, b64(32))).status, 401);
  const ok = await signIn(email, authKey);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.email, email);
  const session = ok.setCookie.find((c) => c.startsWith("appo.session_token="));
  assert.ok(session, "session cookie set");
  assert.match(session, /HttpOnly/i);
  assert.match(session, /SameSite=Strict/i);
  const cookie = ok.cookies.join("; ");

  const me = await call("GET", "/api/account", { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.data.username, email);
  const pull = await call("GET", "/api/sync/pull?since=0", { cookie });
  assert.equal(pull.status, 200);
  assert.deepEqual(pull.data.items.map((i) => i.id), ["n1"]);
  const push = await call("POST", "/api/sync/push", { cookie, body: { items: [{ id: "n2", data: "y" }] } });
  assert.equal(push.status, 200);

  // Another site can't use the cookie for changes.
  const csrf = await call("POST", "/api/sync/push", {
    cookie,
    origin: "https://evil.example",
    body: { items: [{ id: "n3", data: "z" }] }
  });
  assert.equal(csrf.status, 403);

  const s = await call("GET", "/api/auth/get-session", { cookie });
  assert.equal(s.status, 200);
  assert.equal(s.data.user.email, email);
  assert.equal(s.data.user.role, "user");

  const out = await call("POST", "/api/auth/sign-out", { cookie, body: {} });
  assert.equal(out.status, 200);
  assert.equal((await call("GET", "/api/account", { cookie })).status, 401);
  await call("DELETE", "/api/account", { token, body: { authKey } });
});

test("only the Better Auth endpoints of this step are open", async () => {
  const email = newEmail();
  const signUp = await call("POST", "/api/auth/sign-up/email", {
    body: { email, password: b64(32), name: email }
  });
  assert.equal(signUp.status, 404);
  for (const path of [
    "/api/auth/admin/impersonate-user",
    "/api/auth/admin/set-user-password",
    "/api/auth/change-password",
    "/api/auth/request-password-reset",
    "/api/auth/update-user",
    "/api/auth/delete-user"
  ])
    assert.equal((await call("POST", path, { body: {} })).status, 404, path);
  // The older endpoints still answer.
  assert.equal((await call("GET", "/api/auth/params?username=" + email)).status, 200);
});

test("password change, deletion and old usernames follow the older tables", async () => {
  const email = newEmail();
  const { token, authKey } = await register(email);
  const cookie = (await signIn(email, authKey)).cookies.join("; ");
  const newKey = b64(32);
  const changed = await call("PUT", "/api/account/password", {
    token,
    body: { authKey, newSalt: b64(16), newAuthKey: newKey, newKeyBundle: "kb2" }
  });
  assert.equal(changed.status, 200);
  // Other sessions end, Better Auth's too; the new password works there.
  assert.equal((await call("GET", "/api/account", { cookie })).status, 401);
  assert.equal((await signIn(email, authKey)).status, 401);
  assert.equal((await signIn(email, newKey)).status, 200);

  const bye = await call("DELETE", "/api/account", { token, body: { authKey: newKey } });
  assert.equal(bye.status, 200);
  assert.equal((await signIn(email, newKey)).status, 401);
});

test("two-step sign-in: Better Auth asks for the code, the older sign-in refuses", async () => {
  const email = newEmail();
  const { token, authKey } = await register(email);
  const cookie = (await signIn(email, authKey)).cookies.join("; ");
  const enable = await call("POST", "/api/auth/two-factor/enable", {
    cookie,
    body: { password: authKey }
  });
  assert.equal(enable.status, 200);
  assert.ok(enable.data.backupCodes.length > 0);
  const secret = new URL(enable.data.totpURI).searchParams.get("secret");
  const verify = await call("POST", "/api/auth/two-factor/verify-totp", {
    cookie,
    body: { code: totp(secret) }
  });
  assert.equal(verify.status, 200);

  const legacy = await call("POST", "/api/auth/login", { body: { username: email, authKey } });
  assert.equal(legacy.status, 403);
  assert.equal(legacy.data.error, "two_factor_required");

  const first = await signIn(email, authKey);
  assert.equal(first.status, 200);
  assert.equal(first.data.twoFactorRedirect, true);
  assert.ok(!first.cookies.some((c) => c.startsWith("appo.session_token=")));
  const second = await call("POST", "/api/auth/two-factor/verify-totp", {
    cookie: first.cookies.join("; "),
    body: { code: totp(secret) }
  });
  assert.equal(second.status, 200);
  const cookie2 = second.cookies.join("; ");
  assert.equal((await call("GET", "/api/account", { cookie: cookie2 })).status, 200);

  await call("DELETE", "/api/account", { cookie: cookie2, body: { authKey } });
  assert.equal((await call("GET", "/api/account", { token })).status, 401);
});

test("admin: role from ADMIN_EMAIL, suspended accounts can't sign in", async () => {
  const health = await call("GET", "/api/health");
  if (!health.data.admin) return; // server started without an admin
  const admin = "admin@example.com";
  const first = await call("POST", "/api/auth/first-access", {
    body: { email: admin, password: "temporary-pass-1" }
  });
  assert.equal(first.status, 200);
  const adminKey = b64(32);
  const made = await call("POST", first.data.exists ? "/api/auth/reset" : "/api/auth/register", {
    body: { username: admin, salt: b64(16), authKey: adminKey, keyBundle: "kb", setupToken: first.data.setupToken }
  });
  assert.ok(made.status === 200 || made.status === 201);
  const adminToken = made.data.token;
  const adminCookie = (await signIn(admin, adminKey)).cookies.join("; ");
  const s = await call("GET", "/api/auth/get-session", { cookie: adminCookie });
  assert.equal(s.data.user.role, "admin");

  const email = newEmail();
  const { token, authKey } = await register(email);
  const userCookie = (await signIn(email, authKey)).cookies.join("; ");
  const notAdmin = await call("GET", "/api/auth/admin/list-users", { cookie: userCookie });
  assert.equal(notAdmin.status, 403);
  const list = await call("GET", "/api/auth/admin/list-users?searchValue=" + email + "&searchField=email", { cookie: adminCookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.users[0].email, email);
  // The older admin API takes the Better Auth cookie too.
  assert.equal((await call("GET", "/api/admin/stats", { cookie: adminCookie })).status, 200);

  const sus = await call("POST", "/api/admin/users/suspend", { token: adminToken, body: { email, suspended: true } });
  assert.equal(sus.status, 200);
  assert.equal((await call("GET", "/api/account", { cookie: userCookie })).status, 401);
  assert.notEqual((await signIn(email, authKey)).status, 200);
  await call("POST", "/api/admin/users/suspend", { token: adminToken, body: { email, suspended: false } });
  assert.equal((await signIn(email, authKey)).status, 200);

  await call("DELETE", `/api/admin/users?email=${encodeURIComponent(email)}`, { token: adminToken });
  assert.equal((await signIn(email, authKey)).status, 401);
  assert.equal((await call("GET", "/api/account", { token })).status, 401);
  await call("DELETE", "/api/account", { token: adminToken, body: { authKey: adminKey } });
});

test("the app's way: bearer token from set-auth-token, one per journal", async () => {
  const email = newEmail();
  const { token: legacyToken, authKey } = await register(email);
  const a = await signIn(email, authKey);
  const b = await signIn(email, authKey);
  assert.ok(a.authToken && b.authToken && a.authToken !== b.authToken);
  // Works without cookies, on every endpoint.
  const me = await call("GET", "/api/account", { token: a.authToken });
  assert.equal(me.status, 200);
  assert.equal(me.data.username, email);
  const push = await call("POST", "/api/sync/push", { token: a.authToken, body: { items: [{ id: "b1", data: "x" }] } });
  assert.equal(push.status, 200);
  // A tampered token is refused.
  const bad = a.authToken.slice(0, -3) + "AAA";
  assert.equal((await call("GET", "/api/account", { token: bad })).status, 401);
  // Logging out ends only that session.
  assert.equal((await call("POST", "/api/auth/logout", { token: a.authToken, body: {} })).status, 200);
  assert.equal((await call("GET", "/api/account", { token: a.authToken })).status, 401);
  assert.equal((await call("GET", "/api/account", { token: b.authToken })).status, 200);
  await call("DELETE", "/api/account", { token: legacyToken, body: { authKey } });
});

test("two-step sign-in with the code, then a bearer token; recovery key still works", async () => {
  const email = newEmail();
  const recoveryAuthKey = b64(32);
  const authKey = b64(32);
  const reg = await call("POST", "/api/auth/register", {
    body: { username: email, salt: b64(16), authKey, keyBundle: "kb", recoveryAuthKey }
  });
  assert.equal(reg.status, 201);
  const token = (await signIn(email, authKey)).authToken;
  const enable = await call("POST", "/api/auth/two-factor/enable", { token, body: { password: authKey } });
  assert.equal(enable.status, 200);
  const secret = new URL(enable.data.totpURI).searchParams.get("secret");
  const verified = await call("POST", "/api/auth/two-factor/verify-totp", { token, body: { code: totp(secret) } });
  assert.equal(verified.status, 200);
  // Turning it on starts a new session: the app keeps the new token.
  const token2 = verified.authToken || token;
  const s = await call("GET", "/api/auth/get-session", { token: token2 });
  assert.equal(s.data.user.twoFactorEnabled, true);

  const first = await signIn(email, authKey);
  assert.equal(first.data.twoFactorRedirect, true);
  assert.equal(first.authToken, null);
  const wrong = await call("POST", "/api/auth/two-factor/verify-totp", { cookie: first.cookies.join("; "), body: { code: "000000" } });
  assert.notEqual(wrong.status, 200);
  const ok = await call("POST", "/api/auth/two-factor/verify-totp", { cookie: first.cookies.join("; "), body: { code: totp(secret) } });
  assert.equal(ok.status, 200);
  assert.ok(ok.authToken);
  assert.equal((await call("GET", "/api/account", { token: ok.authToken })).status, 200);

  // Lost phone and forgotten password: the recovery key still signs in.
  const rec = await call("POST", "/api/auth/recover", { body: { username: email, recoveryAuthKey } });
  assert.equal(rec.status, 200);
  await call("DELETE", "/api/account", { token: ok.authToken, body: { authKey } });
});
