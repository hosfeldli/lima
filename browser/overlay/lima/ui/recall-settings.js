/* Settings → Privacy & Security → Remember what you read: five switches,
 * each off until you turn it on, what's kept, per-site and per-container
 * exclusions, and Forget everything. LimaRecall does the work. */
import { bridge, el, errorText, icon, relativeTime } from "./lib.js";

const recall = (action, data = {}) => bridge.browser("recall", { action, ...data });

export function recallSettings() {
  const status = el("p", { class: "muted", role: "status" });
  const root = el("div", { class: "recall-settings" });
  let state = null;
  const set = async (key, value, done) => {
    try { state = await recall("set", { key, value }); paint(); status.textContent = done ?? ""; }
    catch (error) { status.textContent = errorText(error); }
  };
  const switchRow = (key, title, detail, onText, offText) => {
    const box = el("input", { type: "checkbox", id: `recall-${key}`, "data-recall": key });
    box.checked = !!state?.[key];
    box.addEventListener("change", () => set(key, box.checked, box.checked ? onText : offText));
    return el("label", { class: "row appearance-checkbox setting-check" }, box,
      el("span", {}, el("strong", { text: title }), el("small", { class: "muted", text: detail })));
  };
  const promise = (glyph, title, text) => el("li", {}, icon(glyph), el("span", {}, el("strong", { text: title }), el("small", { class: "muted", text })));

  function paint() {
    if (!state) return;
    const keep = el("select", { "aria-label": "Keep pages you read for", id: "recall-retention", disabled: !state.read && !state.images,
      onchange: event => set("retentionDays", Number(event.target.value), `Pages you read are kept for ${event.target.selectedOptions[0].textContent}.`) },
    [[30, "30 days"], [90, "90 days"], [365, "a year"]].map(([value, text]) => el("option", { value: String(value), text, selected: value === state.retentionDays })));
    const everywhere = el("select", { "aria-label": "Show what changed on", id: "recall-changes-where", disabled: !state.changes,
      onchange: event => set("changesEverywhere", event.target.value === "all") },
    el("option", { value: "chosen", text: "Only sites I choose", selected: !state.changesEverywhere }),
    el("option", { value: "all", text: "Every site I come back to", selected: state.changesEverywhere }));
    const watched = el("textarea", { rows: "2", id: "recall-change-sites", disabled: !state.changes || state.changesEverywhere,
      placeholder: "One site per line, like news.example.com. Or use “Show What Changed on This Site” in Lima Search.", "aria-label": "Sites to show what changed on" });
    watched.value = state.changeSites.join("\n");
    watched.addEventListener("change", () => set("changeSites", watched.value.split("\n"), "Saved."));
    const never = el("textarea", { rows: "3", id: "recall-excluded-sites", placeholder: "One site per line, like example.com", "aria-label": "Never remember these sites" });
    never.value = state.excludedSites.join("\n");
    never.addEventListener("change", () => set("excludedSites", never.value.split("\n"), "Saved. Anything kept from those sites is forgotten."));
    const containers = el("div", { class: "recall-containers" }, state.containers.length
      ? state.containers.map(item => {
        const box = el("input", { type: "checkbox", "data-container": String(item.id), disabled: item.vault || item.throwaway,
          checked: item.vault || item.throwaway || state.excludedContainers.includes(item.id) });
        box.addEventListener("change", () => {
          const next = new Set(state.excludedContainers);
          if (box.checked) next.add(item.id); else next.delete(item.id);
          set("excludedContainers", [...next], box.checked ? `Nothing from ${item.name} is remembered.` : `${item.name} is remembered like your other tabs.`);
        });
        return el("label", { class: "row appearance-checkbox" }, box, `${item.name}${item.vault ? " (the vault, never)" : item.throwaway ? " (throwaway, never)" : ""}`);
      })
      : [el("small", { class: "muted", text: "You have no containers. The vault, when you make one, is never remembered." })]);
    const kept = state.status;
    const sites = el("ul", { class: "learning-items recall-sites", "aria-label": "Sites Lima remembers" },
      (state.sites ?? []).slice(0, 40).map(item => el("li", { class: "learning-item", "data-site": item.site },
        el("span", { class: "learning-words" }, el("span", { text: item.site }),
          el("small", { class: "muted", text: `${item.pages} ${item.pages === 1 ? "page" : "pages"} · last ${relativeTime(item.lastAt)}` })),
        el("button", { type: "button", class: "ghost", "aria-label": `Forget ${item.site}`, onclick: async () => {
          try { state = await recall("forgetSite", { site: item.site }); paint(); status.textContent = `Forgot everything from ${item.site}.`; }
          catch (error) { status.textContent = errorText(error); }
        } }, "Forget"))));
    const summary = kept
      ? `${kept.pages} ${kept.pages === 1 ? "page" : "pages"} remembered${kept.images ? `, with text from ${kept.images} ${kept.images === 1 ? "picture" : "pictures"}` : ""}${kept.queued ? ` (${kept.queued} waiting for the Mac to be idle)` : ""}. Open tabs searched: ${state.openTabs}.`
      : "Nothing is remembered.";
    const forgetAll = el("button", { type: "button", class: "danger", id: "recall-forget-all", onclick: async () => {
      if (!confirm("Forget everything Lima remembered of what you read? Pages, text from pictures, paragraph fingerprints and closed tabs' snapshots are all deleted.")) return;
      try { state = await recall("forgetAll"); paint(); status.textContent = "Forgotten. Lima keeps nothing of what you read."; }
      catch (error) { status.textContent = errorText(error); }
    } }, "Forget Everything");
    root.replaceChildren(
      el("p", { class: "muted", text: "Lima can remember what you read so you can find it again by what it said, see what changed on pages you come back to, search inside your open tabs and step back through a tab's past. Each part is off until you turn it on. It all stays on this Mac, encrypted, and nothing is uploaded or used to train anything." }),
      el("ul", { class: "learning-promises" },
        promise("lock", "Only on this Mac", "Sealed in Lima's encrypted store. No cloud, no generative AI."),
        promise("eye-off", "Never private windows", "Nor the vault, containers you exclude, or sites you list below."),
        promise("key", "Never sign-ins, banks or health", "Pages with a password field, sign-in, banking, mail and health sites are skipped."),
        promise("trash", "Yours to forget", "Forget a site or everything below. Clearing History clears it too.")),
      switchRow("read", "Remember pages I read", "Pages you spend time on (20 seconds on screen, or 10 with a scroll) are kept as text, so Lima Search finds them by what they said: “that article about Postgres vacuum from last month”.",
        "On. Pages you read from now on are remembered.", "Off. Nothing more is remembered; what's kept stays until it expires or you forget it."),
      el("label", { class: "row" }, "Keep pages you read for", keep),
      switchRow("images", "Read text in pictures", "macOS reads the text in larger pictures on pages you read, only while your Mac is idle and plugged in, and that text becomes searchable too.",
        "On. Pictures are read when your Mac is idle on power.", "Off. No more pictures are read."),
      switchRow("changes", "Show what changed since my last visit", "Paragraphs that changed since you last came back get a soft lime underline, with a bar to dismiss them. Lima keeps a short fingerprint of each paragraph.",
        "On. Changes show from your next visit.", "Off."),
      el("label", { class: "row" }, "Show changes on", everywhere), watched,
      switchRow("tabsText", "Search inside open tabs", "Lima Search finds words inside your open tabs and jumps to the line. Kept in memory only, never saved.",
        "On. Your open tabs' text is searchable as pages load.", "Off. Open tabs' text is let go."),
      switchRow("tabPast", "Keep a past for each tab", "Snapshots of each tab as you browse (picture, scroll position and what you typed) to scrub through from the tab's menu or by holding Back. They go with the tab, or stay with Browsing Rewind's closed pages.",
        "On. Hold Back or use the tab's menu to scrub through its past.", "Off. Tabs' snapshots are let go."),
      el("h3", { class: "learning-heading", text: "Never remember" }),
      el("label", { class: "row column" }, el("span", { text: "These sites" }), never),
      el("div", {}, el("span", { class: "muted", text: "These containers" }), containers),
      el("h3", { class: "learning-heading", text: "What Lima remembers" }),
      el("p", { class: "muted", id: "recall-summary", text: summary }), sites,
      el("div", { class: "row learning-reset" }, forgetAll), status);
  }
  recall("state").then(next => { state = next; paint(); }).catch(error => root.replaceChildren(el("p", { class: "error", text: errorText(error) })));
  return root;
}
