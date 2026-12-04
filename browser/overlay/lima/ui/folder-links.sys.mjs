/* A folder's links to share: a Markdown list for plain text and a list
 * with links for apps that paste formatted text (Mail, Notes, Docs).
 * Folders inside it become nested lists under their names. Pure.
 *
 * A folder is { label, items: [{ title, url } | folder] }. */

const escapeMarkdown = text => String(text ?? "").replace(/([\\[\]*_`<>])/g, "\\$1").replace(/\s+/g, " ").trim();
const escapeHTML = text => String(text ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
import { cleanLink } from "./formatter.sys.mjs";

// Shared links leave off tracking parameters (utm_, fbclid…).
const linkTarget = url => String(cleanLink(url)?.url ?? url).replace(/[()\s]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
const web = url => /^https?:\/\//.test(String(url ?? ""));

/** How many links a folder (and the folders in it) shares. */
export function linkCount(folder) {
  return folder.items.reduce((sum, item) => sum + (item.items ? linkCount(item) : web(item.url) ? 1 : 0), 0);
}

export function folderLinks(folder) {
  const markdown = [`**${escapeMarkdown(folder.label) || "Folder"}**`, ""];
  const lines = (items, depth) => {
    for (const item of items) {
      const indent = "  ".repeat(depth);
      if (item.items) {
        if (!linkCount(item)) continue;
        markdown.push(`${indent}- ${escapeMarkdown(item.label) || "Folder"}`);
        lines(item.items, depth + 1);
      } else if (web(item.url)) markdown.push(`${indent}- [${escapeMarkdown(item.title) || escapeMarkdown(item.url)}](${linkTarget(item.url)})`);
    }
  };
  lines(folder.items, 0);
  const list = items => {
    const rows = items.map(item => item.items ? (linkCount(item) ? `<li>${escapeHTML(item.label || "Folder")}${list(item.items)}</li>` : "")
      : web(item.url) ? `<li><a href="${escapeHTML(cleanLink(item.url)?.url ?? item.url)}">${escapeHTML(item.title || item.url)}</a></li>` : "").join("");
    return rows ? `<ul>${rows}</ul>` : "";
  };
  return { markdown: markdown.join("\n"), html: `<p><strong>${escapeHTML(folder.label || "Folder")}</strong></p>${list(folder.items)}`, count: linkCount(folder) };
}
