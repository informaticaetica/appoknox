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

import { D1Database } from "./types";
import { HttpError, hmac, now } from "./util";

export async function ipKey(request: Request, secret: string) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  // Only a keyed hash of the IP is stored, and only for the rate limit window.
  return hmac(secret, "ip:" + ip);
}

export async function checkLimit(
  db: D1Database,
  key: string,
  limit: { max: number; window: number }
) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM attempts WHERE key = ? AND at > ?`)
    .bind(key, now() - limit.window)
    .first<{ n: number }>();
  if (row && row.n >= limit.max)
    throw new HttpError(
      429,
      "too_many_attempts",
      "Too many attempts, try later"
    );
}

export async function recordAttempt(db: D1Database, ...keys: string[]) {
  const t = now();
  await db.batch([
    // Old entries are pruned as we go, so the table stays small.
    db.prepare(`DELETE FROM attempts WHERE at < ?`).bind(t - 60 * 60 * 1000),
    ...keys.map((k) =>
      db.prepare(`INSERT INTO attempts (key, at) VALUES (?, ?)`).bind(k, t)
    )
  ]);
}
