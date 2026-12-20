/* Firefox's and Zen's own pages that Lima dresses as its own
 * (LimaFirefoxPages). Pure, so `browser/tests` runs it in Node. Each entry:
 * the label, title and sentence Lima puts at the top, and the page's own
 * heading that it replaces. The page's buttons and behaviour stay Firefox's. */

export const PAGES = {
  tabcrashed: { label: "Tab crashed", title: "This tab crashed",
    body: "Lima reloads a crashed tab by itself, but this one crashed again within a minute, so Lima waited for you. Your other tabs are fine.",
    hide: ["#crashed-title", ".title"] },
  sessionrestore: { label: "Restore", title: "Lima closed unexpectedly",
    body: "Choose the windows and tabs to bring back. Nothing is lost until you close this tab.",
    hide: [".title", "#title"] },
  restartrequired: { label: "Restart", title: "Lima needs to restart",
    body: "Lima was updated while it was open. Restart to finish; your windows and tabs come back.",
    hide: [".title", "#error-title"] },
  welcomeback: { label: "Restored", title: "Lima is reset and ready",
    body: "Your bookmarks, history and passwords were kept. Choose what to restore.",
    hide: [".title"] },
  privatebrowsing: { label: "Private window", title: "This window is private",
    body: "When you close it, Lima forgets the pages you opened here, their cookies and site data, and what you searched. Downloads and bookmarks you make stay. Your network and the sites you visit can still see you.",
    start: true },
  newtab: { label: "New tab", title: "", body: "", start: true },
  home: { label: "New tab", title: "", body: "", start: true },
};

/** The page's about: name ("tabcrashed"), or "" for any other address. */
export function firefoxPageOf(documentURI) {
  const match = /^about:([a-z]+)/i.exec(String(documentURI ?? ""));
  if (!match) return "";
  const name = match[1].toLowerCase();
  return PAGES[name] ? name : "";
}

/** Addresses Lima opens in its own page instead (LimaFirefoxPages.install):
 * Firefox View's tabs and recent browsing are Browsing Rewind's. */
export const REDIRECTS = {
  firefoxview: "about:lima?view=rewind",
};

/** The Lima page for a typed or linked Firefox address, or null. */
export function redirectFor(spec) {
  const match = /^about:([a-z]+)([?#].*)?$/i.exec(String(spec ?? ""));
  return match ? REDIRECTS[match[1].toLowerCase()] ?? null : null;
}
