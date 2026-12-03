// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and the hero window, where
// the broom closes duplicates and blank tabs and gathers related ones into
// named groups, Clear All sweeps temporary tabs, and Undo puts them back.
// Rows move with Lima's own timings; under Reduce Motion they crossfade.
(() => {
  "use strict";
  const FEED = "https://storage.googleapis.com/lima-updates-940267100054/stable/latest.json";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = ms => new Promise(resolve => setTimeout(resolve, reduced ? Math.min(ms, 140) : ms));

  /* Release: the version, date and size from the signed update feed. */
  fetch(FEED, { cache: "no-store" })
    .then(response => (response.ok ? response.json() : Promise.reject(response.status)))
    .then(feed => {
      if (!/^\d+\.\d+\.\d+$/.test(feed.version)) throw new Error("unexpected feed");
      const date = new Date(feed.publishedAt);
      const when = isNaN(date) ? "" : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      const release = $("#release");
      if (release && document.documentElement.dataset.platform !== "other") {
        release.textContent = `Version ${feed.version}${when ? `, ${when}` : ""} · Free and open source · No account · Apple Silicon · macOS 14 or later`;
      }
      for (const node of $$("[data-version]")) node.textContent = `Version ${feed.version}`;
      for (const node of $$("[data-version-plain]")) node.textContent = `${feed.version}${when ? ` (${when})` : ""}`;
      if (Number.isFinite(feed.bytes)) for (const node of $$("[data-size]")) node.textContent = `${Math.round(feed.bytes / 1e6)} MB`;
      for (const node of $$("[data-sums]")) { node.href = FEED.replace(/latest\.json$/, `${feed.version}/SHA256SUMS`); node.hidden = false; }
      for (const node of $$("[data-notes]")) node.href = `https://github.com/hosfeldli/lima/releases/tag/v${feed.version}`;
    })
    .catch(() => { /* The download still works: /download/mac always points at the newest build. */ });

  /* Not on a Mac: the download buttons offer to send the link to one. */
  const mac = /Macintosh|Mac OS X/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
  if (!mac) {
    document.documentElement.dataset.platform = "other";
    for (const note of $$("[data-platform-note]")) note.textContent = "Lima is for Macs with Apple Silicon. Send yourself the link.";
    for (const link of $$("[data-download]")) {
      const label = [...link.childNodes].find(node => node.nodeType === 3 && node.textContent.trim());
      if (label) label.textContent = "Send to my Mac";
      link.addEventListener("click", async event => {
        event.preventDefault();
        const url = `${location.origin}/`;
        try {
          if (navigator.share) await navigator.share({ title: "Lima for Mac", url });
          else { await navigator.clipboard.writeText(url); if (label) label.textContent = "Link copied"; }
        } catch {}
      });
    }
  }

  /* The top bar gains its hairline once the page scrolls. */
  const bar = $(".topbar");
  if (bar) {
    const mark = () => bar.toggleAttribute("data-scrolled", scrollY > 8);
    addEventListener("scroll", mark, { passive: true });
    mark();
  }

  /* The hero window. */
  const demo = $("[data-demo]");
  if (!demo) return;
  const list = $("[data-temp]", demo);
  const toast = $(".toast", demo);
  const toastText = $(".toast-text", demo);
  const broom = $('[data-action="cleanup"]', demo);
  const clear = $('[data-action="clear"]', demo);
  const MOVE = 220;
  let saved = null;
  let busy = false;

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const rows = () => $$(".row", list);
  const say = (strong, rest = "") => {
    toastText.replaceChildren();
    const lead = document.createElement("strong");
    lead.textContent = strong;
    toastText.append(lead);
    if (rest) {
      const tail = document.createElement("span");
      tail.textContent = rest;
      toastText.append(tail);
    }
    toast.hidden = false;
    // Restart the arrival when one toast replaces another.
    toast.style.animation = "none";
    void toast.offsetWidth;
    toast.style.animation = "";
  };

  /* Moves rows from where they were to where they are now (FLIP). */
  const flip = (before) => {
    if (reduced) return;
    for (const row of rows()) {
      const was = before.get(row);
      if (!was) continue;
      const now = row.getBoundingClientRect();
      const dy = was.top - now.top, dx = was.left - now.left;
      if (Math.abs(dy) < 1 && Math.abs(dx) < 1) continue;
      row.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: MOVE, easing: "cubic-bezier(.2, .8, .25, 1)" });
    }
  };
  const positions = () => new Map(rows().map(row => [row, row.getBoundingClientRect()]));
  const leave = async nodes => {
    for (const node of nodes) node.classList.add("leaving");
    if (nodes.length) await wait(MOVE);
    for (const node of nodes) node.remove();
  };
  const remember = () => { saved = list.innerHTML; };

  const folderIcon = () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#i-folder");
    svg.append(use);
    return svg;
  };

  /* Bring the whole window into view first, so the toast is seen. */
  const reveal = () => {
    const frame = $(".window-frame", demo).getBoundingClientRect();
    if (frame.bottom > innerHeight - 8) scrollBy({ top: frame.bottom - innerHeight + 24, behavior: reduced ? "auto" : "smooth" });
  };

  async function cleanUp() {
    if (busy) return;
    reveal();
    broom.setAttribute("data-used", "");
    const closing = rows().filter(row => row.dataset.close);
    const byGroup = new Map();
    for (const row of rows()) {
      const name = row.dataset.group;
      if (!name || row.closest(".group")) continue;
      byGroup.set(name, [...(byGroup.get(name) ?? []), row]);
    }
    const groups = [...byGroup].filter(([, members]) => members.length > 1);
    if (!closing.length && !groups.length) { say("Already tidy"); return; }
    busy = true;
    remember();
    broom.setAttribute("data-working", "");
    await leave(closing);
    const start = positions();
    const made = [];
    for (const [name, members] of groups) {
      const group = document.createElement("li");
      group.className = "group";
      const label = document.createElement("div");
      label.className = "group-label";
      label.setAttribute("data-fresh", "");
      const title = document.createElement("span");
      title.textContent = name;
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = String(members.length);
      label.append(folderIcon(), title, count);
      group.append(label, ...members);
      list.append(group);
      made.push(group);
    }
    flip(start);
    for (const group of made) {
      group.classList.add("arriving");
      $(".group-label", group).animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: reduced ? 0 : 200, delay: reduced ? 0 : 120, fill: "backwards" });
    }
    await wait(MOVE + 140);
    broom.removeAttribute("data-working");
    // Lima's own wording: the tabs sorted into groups, then what closed.
    const sorted = groups.reduce((sum, [, members]) => sum + members.length, 0);
    // One kind closed is named; a mix is a count (LimaSidebar cleanupWords).
    const dupes = closing.filter(row => row.dataset.close === "duplicate").length;
    const closed = !closing.length ? "" : dupes === closing.length ? `${plural(dupes, "duplicate")} closed`
      : dupes === 0 ? `${plural(closing.length, "empty tab")} closed` : `${plural(closing.length, "tab")} closed`;
    say(`${plural(sorted, "tab")} in ${plural(groups.length, "group")}`, closed);
    busy = false;
  }

  async function clearAll() {
    if (busy) return;
    reveal();
    const current = $(".row.current", list);
    const going = [...list.children].filter(node => node !== current);
    const count = rows().filter(row => row !== current).length;
    if (!count) { say("No temporary tabs"); return; }
    busy = true;
    remember();
    await leave(going);
    current?.setAttribute("data-kept", "");
    say(`${plural(count, "tab")} cleared`, "the one you're on stays");
    setTimeout(() => current?.removeAttribute("data-kept"), 1600);
    busy = false;
  }

  async function undo() {
    if (busy || saved === null) return;
    busy = true;
    list.innerHTML = saved;
    saved = null;
    for (const node of list.children) node.classList.add("arriving");
    toast.hidden = true;
    await wait(220);
    for (const node of list.children) node.classList.remove("arriving");
    busy = false;
  }

  broom.addEventListener("click", cleanUp);
  clear.addEventListener("click", clearAll);
  $('[data-action="undo"]', demo).addEventListener("click", undo);
})();
