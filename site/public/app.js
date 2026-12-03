// lima.liamhosfeld.com: the live release details from the signed update
// feed, a "send to my Mac" fallback off the Mac, and the sidebar demo, where
// the broom gathers related tabs and Clear All sweeps the temporary ones,
// each with Undo. Under Reduce Motion rows crossfade instead of travelling.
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

  /* The sidebar demo. */
  const demo = $('[data-demo="sidebar"]');
  if (!demo) return;
  const list = $("[data-temp]", demo);
  const toast = $(".toast", demo);
  const toastText = $(".toast-text", demo);
  const broom = $('[data-action="cleanup"]', demo);
  const clear = $('[data-action="clear"]', demo);
  const original = [...list.children];
  let undo = null;
  let hideTimer = 0;
  let busy = false;

  function say(text, onUndo) {
    clearTimeout(hideTimer);
    undo = onUndo;
    toastText.textContent = text;
    toast.hidden = false;
    // Re-run the entrance for a new message.
    toast.style.animation = "none";
    void toast.offsetWidth;
    toast.style.animation = "";
    hideTimer = setTimeout(() => { toast.hidden = true; undo = null; }, 6000);
  }

  function restore() {
    for (const node of $$(".group-label", list)) node.remove();
    list.replaceChildren(...original);
    for (const row of original) {
      row.classList.remove("sweeping", "in-group", "is-kept");
      row.classList.add("returning");
      row.addEventListener("animationend", () => row.classList.remove("returning"), { once: true });
    }
    clear.disabled = false;
    broom.disabled = false;
  }

  async function act(run) {
    if (busy) return;
    busy = true;
    try { await run(); } finally { busy = false; }
  }

  broom.addEventListener("click", () => act(async () => {
    broom.classList.add("working");
    const closing = original.filter(row => row.hasAttribute("data-dupe") || row.hasAttribute("data-blank"));
    for (const row of closing) row.classList.add("sweeping");
    await wait(220);
    for (const row of closing) row.remove();
    const recipes = original.filter(row => row.dataset.kind === "recipe" && row.isConnected);
    const current = $(".current", list);
    const label = document.createElement("li");
    label.className = "group-label";
    label.textContent = "Pasta recipes";
    current.after(label);
    label.after(...recipes);
    for (const row of [current, ...recipes]) row.classList.add("in-group");
    label.after(current);
    await wait(220);
    broom.classList.remove("working");
    broom.disabled = true;
    say(`3 tabs grouped · ${closing.length} closed`, restore);
  }));

  clear.addEventListener("click", () => act(async () => {
    const rows = $$(".row", list);
    const kept = rows.filter(row => row.classList.contains("current"));
    const closing = rows.filter(row => !kept.includes(row));
    for (const row of closing) row.classList.add("sweeping");
    for (const node of $$(".group-label", list)) node.classList.add("row", "sweeping");
    await wait(220);
    for (const row of closing) row.remove();
    for (const node of $$(".group-label", list)) node.remove();
    for (const row of kept) { row.classList.remove("in-group"); row.classList.add("is-kept"); }
    clear.disabled = true;
    broom.disabled = true;
    say(`${closing.length} tabs cleared · ${kept.length} kept`, restore);
  }));

  $(".toast-undo", demo).addEventListener("click", () => {
    if (!undo) return;
    const run = undo;
    undo = null;
    toast.hidden = true;
    run();
  });
})();
