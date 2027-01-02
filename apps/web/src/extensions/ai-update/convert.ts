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
import { Marked } from "marked";
import TurndownService from "turndown";
import { cleanHtml } from "../../common/appotree-io";

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*"
});

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// HTML written by an assistant stays visible text and never runs.
const marked = new Marked({
  breaks: true,
  // An address typed as plain text stays plain text.
  tokenizer: { url: () => undefined },
  renderer: {
    html: ({ text }) => escapeHtml(text),
    checkbox: () => "",
    image: ({ text }) => escapeHtml(text)
  }
});

export function noteToMarkdown(html: string) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  // The editor wraps each list item in a paragraph. Without it lists stay compact.
  body.querySelectorAll("li > p:first-child").forEach((p) => {
    if (p.parentElement!.querySelectorAll(":scope > p").length === 1)
      p.replaceWith(...Array.from(p.childNodes));
  });
  return turndown.turndown(body).trim();
}

const BLOCKS = /^(P|H[1-6]|UL|OL|LI|HR|BLOCKQUOTE|PRE)$/;
const isBlock = (node: Node | null) =>
  node instanceof Element && BLOCKS.test(node.tagName);

/** Line breaks between blocks are only formatting of the HTML. */
const isLayout = (node: Node) =>
  node instanceof Text &&
  !node.data.trim() &&
  !node.parentElement?.closest("pre") &&
  (isBlock(node.previousSibling) || isBlock(node.nextSibling));

export function markdownToNote(markdown: string) {
  const html = cleanHtml(marked.parse(markdown, { async: false }));
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const visit = (node: Node) =>
    Array.from(node.childNodes).forEach((child) =>
      isLayout(child) ? child.remove() : visit(child)
    );
  visit(body);
  return body.innerHTML || "<p></p>";
}

/** Attributes that an update may lose: the editor writes them again. */
const IGNORED = new Set(["data-block-id", "data-spacing", "target", "rel", "spellcheck"]);
const SAME: Record<string, string> = { B: "STRONG", I: "EM" };

/** Structure and text of a note, without what does not change its meaning. */
function outline(html: string) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const visit = (node: Node): string => {
    if (node instanceof Text) {
      const text = node.textContent || "";
      if (node.parentElement?.closest("pre")) return escapeHtml(text.trimEnd());
      if (isLayout(node)) return "";
      return escapeHtml(text.replace(/\s+/g, " "));
    }
    if (!(node instanceof Element)) return "";
    const attributes = Array.from(node.attributes)
      .filter((a) => !IGNORED.has(a.name))
      .map((a) => ` ${a.name}=${a.value}`)
      .sort()
      .join("");
    const inside = Array.from(node.childNodes).map(visit).join("").trim();
    const tag = SAME[node.tagName] || node.tagName;
    if (tag === "P" && !inside) return "";
    // In a list, "<li>text</li>" and "<li><p>text</p></li>" are the same item.
    if (tag === "P" && !attributes && node.parentElement?.tagName === "LI")
      return inside;
    return `<${tag}${attributes}>${inside}</${tag}>`;
  };
  return Array.from(body.childNodes).map(visit).join("").trim();
}

export const sameNote = (a: string, b: string) => outline(a) === outline(b);

/**
 * True when the note survives the trip to Markdown and back. Images, files,
 * tables, colours, check lists and links between notes do not, so those notes
 * are refused instead of losing something silently.
 */
export const canConvert = (html: string) =>
  sameNote(html, markdownToNote(noteToMarkdown(html)));

/** Identifies the title and text that were shared. */
export async function noteVersion(title: string, markdown: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([title, markdown]))
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
