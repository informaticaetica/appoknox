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

/**
 * Simple Markdown, as assistants write it, to the HTML of a note: headings,
 * lists, quotes, code blocks, bold, italic, code and web links. The text is
 * escaped first, so HTML inside a draft stays visible text and never runs.
 */
export function draftToHtml(markdown: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | undefined;
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
    paragraph = [];
  };
  const endList = () => {
    if (list) out.push(`</${list}>`);
    list = undefined;
  };
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      endParagraph();
      endList();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    const item = /^\s*(?:([-*+])|\d{1,9}[.)])\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (item) {
      endParagraph();
      const kind = item[1] ? "ul" : "ol";
      if (list !== kind) {
        endList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li><p>${inline(item[2])}</p></li>`);
      continue;
    }
    if (!line.trim()) {
      endParagraph();
      // A blank line between items does not restart a numbered list.
      if (!/^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(lines[i + 1] || "")) endList();
      continue;
    }
    endList();
    if (heading) {
      endParagraph();
      out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      endParagraph();
      out.push("<hr>");
    } else if (quote) {
      endParagraph();
      out.push(`<blockquote><p>${inline(quote[1])}</p></blockquote>`);
    } else paragraph.push(line.trim());
  }
  endParagraph();
  endList();
  return out.join("") || "<p></p>";
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(text: string): string {
  // Code and links are set apart, so bold and italic leave them alone.
  const kept: string[] = [];
  const keep = (html: string) => `\uE000${kept.push(html) - 1}\uE000`;
  return escapeHtml(text.replace(/\uE000/g, ""))
    .replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
      `${keep(`<a href="${url}">`)}${label}${keep("</a>")}`)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^\s_](?:[^_]*[^\s_])?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/\uE000(\d+)\uE000/g, (_, n) => kept[Number(n)]);
}
