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

function escape(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The public page of one note: plain text, no scripts. */
export function notePageHtml(rawTitle: string, text: string) {
  const title = escape(rawTitle || "Nota");
  return '<!doctype html><html lang="it"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + " · Appojournal</title>" +
    '<style>body{margin:0;background:#eef3f8;color:#17324d;font:18px/1.65 system-ui,sans-serif}' +
    'main{max-width:760px;margin:auto;padding:20px;overflow-wrap:anywhere}header{font-weight:700;color:#24557d}' +
    'h1{font-size:clamp(28px,6vw,48px);line-height:1.2}.text{white-space:pre-wrap}</style></head><body><main>' +
    '<header>Appojournal · Nota pubblica in sola lettura</header><article><h1>' + title +
    '</h1><div class="text">' + escape(text) + '</div></article></main></body></html>';
}
